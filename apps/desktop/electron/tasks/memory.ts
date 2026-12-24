/** Project memory on disk: one small JSON file per project folder. Never leaves this computer. */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MAX_NOTE_CHARS, MAX_NOTES, MEMORY_KINDS, relevantNotes, sameNote, type MemoryKind, type MemoryNote } from "../../src/shared/memory";
import { maskSecrets } from "../../src/shared/task-handoff";

const key = (dir: string): string => path.resolve(dir).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

export function createMemoryStore(base: () => string) {
  const file = (dir: string): string => path.join(base(), `${createHash("sha1").update(key(dir)).digest("hex").slice(0, 16)}.json`);

  function list(dir: string): MemoryNote[] {
    try {
      const o = JSON.parse(readFileSync(file(dir), "utf8")) as { notes?: MemoryNote[] };
      return Array.isArray(o.notes) ? o.notes : [];
    } catch {
      return [];
    }
  }

  function write(dir: string, notes: MemoryNote[]): void {
    const f = file(dir);
    if (!notes.length && !existsSync(f)) return;
    mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ project: path.resolve(dir), notes }), "utf8");
    renameSync(tmp, f);
  }

  const kindOf = (k: unknown): MemoryKind => MEMORY_KINDS.find((x) => x === k) ?? "reference";
  const clean = (s: string): string => maskSecrets(s.replace(/\s+/g, " ").trim()).slice(0, MAX_NOTE_CHARS);

  function add(dir: string, kind: unknown, raw: string, from: string): { ok: true } | { error: string } {
    const text = clean(raw);
    if (!text) return { error: "empty" };
    const notes = list(dir);
    if (notes.some((n) => sameNote(n.text, text))) return { ok: true };
    if (notes.length >= MAX_NOTES) return { error: "The project's notes are full. The user can remove old ones." };
    notes.push({ id: randomUUID(), kind: kindOf(kind), text, at: Date.now(), from });
    write(dir, notes);
    return { ok: true };
  }

  /** The user's edit: change a note, pin it, or remove it (empty text). */
  function edit(dir: string, id: string, change: { text?: string; kind?: unknown; pinned?: boolean }): MemoryNote[] {
    const notes = list(dir).flatMap((n) => {
      if (n.id !== id) return [n];
      const text = change.text === undefined ? n.text : clean(change.text);
      if (!text) return [];
      return [{ ...n, text, ...(change.kind ? { kind: kindOf(change.kind) } : {}), ...(change.pinned === undefined ? {} : { pinned: change.pinned }) }];
    });
    write(dir, notes);
    return notes;
  }

  return { list, add, edit, recall: (dir: string, request: string): string[] => relevantNotes(list(dir), request).map((n) => `(${n.kind}) ${n.text}`) };
}
