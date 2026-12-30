/** Projects that a connected Drift sends here, and what became of them on the way back. */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import type { HostCore } from "./core";
import type { HostExtras } from "./server";
import type { Transfers } from "./transfers";
import { importBundle, isRepo, makeBundle } from "../hosts/git-carry";
import { hashFile, listFolder, unpack, writePack } from "../hosts/pack";
import { faultOfName } from "../../src/shared/received-names";

export function hostProjects(deps: { dataDir: string; workFolder: string; core: Pick<HostCore, "service">; transfers: Transfers }): HostExtras {
  const incoming = path.join(deps.dataDir, "incoming");
  const outgoing = path.join(deps.dataDir, "outgoing");
  rmSync(outgoing, { recursive: true, force: true });
  /** Only what came over the connection just now. */
  const sent = (file: unknown): string | null => {
    const at = path.resolve(String(file ?? ""));
    return at.startsWith(incoming + path.sep) && existsSync(at) ? at : null;
  };
  const newFolder = (name: unknown): string => {
    const plain = String(name ?? "").replace(/[\\/:\x00-\x1f]/g, " ").trim().slice(0, 80);
    const base = plain && !faultOfName(plain) ? plain : "project";
    mkdirSync(deps.workFolder, { recursive: true });
    for (let i = 1; ; i++) {
      const dir = path.join(deps.workFolder, i > 1 ? `${base}-${i}` : base);
      if (!existsSync(dir)) return dir;
    }
  };
  /** Where the work of a task lies: its own copy, or the project. */
  const folderOf = (id: string): string | null => {
    const t = deps.core.service.client.state().tasks.find((x) => x.id === id);
    if (!t) return null;
    const dir = t.worktree && !t.worktree.removed ? t.worktree.path : t.projectDir;
    return existsSync(dir) ? dir : null;
  };

  return {
    "host:project-import": async (raw) => {
      const a = (raw ?? {}) as { file?: unknown; kind?: unknown; name?: unknown; ref?: unknown; branch?: unknown; changes?: unknown };
      const file = sent(a.file);
      if (!file) return { error: "no_transfer" };
      const dir = newFolder(a.name);
      const tmp = path.join(path.dirname(dir), `.drift-new-${randomUUID().slice(0, 8)}`);
      try {
        let r: { ok: true } | { error: string };
        if (a.kind === "git") {
          mkdirSync(tmp);
          r = await importBundle(tmp, file, String(a.ref ?? ""), { branch: String(a.branch ?? ""), changes: a.changes === true });
        } else r = unpack(file, tmp);
        if ("error" in r) return r;
        const { renameSync } = await import("node:fs");
        // Under its name only when it is whole.
        renameSync(tmp, dir);
        return { ok: true, dir: realpathSync(dir) };
      } catch (err) {
        return { error: (err as NodeJS.ErrnoException).code === "ENOSPC" ? "disk_full" : "failed" };
      } finally {
        rmSync(tmp, { recursive: true, force: true });
        rmSync(path.dirname(file), { recursive: true, force: true });
      }
    },

    /** `have`: commits the other side has. `base`: hashes of what it sent, for a folder without Git. */
    "host:project-result": async (raw) => {
      const a = (raw ?? {}) as { id?: unknown; ref?: unknown; have?: unknown; base?: unknown };
      const dir = folderOf(String(a.id ?? ""));
      if (!dir) return { error: "not_found" };
      mkdirSync(outgoing, { recursive: true, mode: 0o700 });
      const file = path.join(outgoing, randomUUID());
      const drop = (): void => rmSync(file, { force: true });
      if (await isRepo(dir)) {
        const ref = String(a.ref ?? "");
        if (!/^refs\/drift\/result\/[\w-]+\/[0-9a-f]{16}$/.test(ref)) return { error: "bad_input" };
        const r = await makeBundle(dir, file, ref, { have: Array.isArray(a.have) ? a.have.map(String) : [], changes: true, message: `Drift: ${String(a.id)}` });
        if ("error" in r) { drop(); return r; }
        return { kind: "git", branch: r.branch || String(a.id), changes: r.changes, left: r.left.slice(0, 50), ...deps.transfers.offer(file, drop) };
      }
      const base = (a.base && typeof a.base === "object" ? a.base : {}) as Record<string, unknown>;
      const l = listFolder(dir);
      if (l.more) return { error: "too_many" };
      const changed = l.files.filter((f) => base[f.path] !== hashFile(path.join(dir, f.path)));
      const here = new Set(l.files.map((f) => f.path));
      const gone = Object.keys(base).filter((p) => !here.has(p) && !existsSync(path.join(dir, p)));
      if (!changed.length && !gone.length) return { error: "nothing_new" };
      writePack(dir, changed, file, gone);
      return { kind: "folder", left: [...l.secrets, ...l.odd, ...l.tooBig].slice(0, 50), ...deps.transfers.offer(file, drop) };
    },
  };
}
