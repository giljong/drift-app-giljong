/**
 * Project memory: short notes that outlive a task. Kept per project folder, so
 * nothing travels between projects. Notes are background for an AI, never
 * instructions: the request and the files always win.
 */
export type MemoryKind = "purpose" | "rule" | "decision" | "preference" | "problem" | "reference";
export const MEMORY_KINDS: readonly MemoryKind[] = ["purpose", "rule", "decision", "preference", "problem", "reference"];

export type MemoryNote = {
  id: string;
  kind: MemoryKind;
  text: string;
  at: number;
  /** "user", or the task whose AI noted it. */
  from: string;
  /** Always given to the AI, whatever the task is about. */
  pinned?: boolean;
};

export const MAX_NOTES = 200;
export const MAX_NOTE_CHARS = 500;
const MAX_GIVEN = 10;
const MAX_GIVEN_CHARS = 2400;

const words = (s: string): Set<string> =>
  new Set(
    (s.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? []).flatMap((w) =>
      // Korean glues particles to a word: compare its beginning.
      /[\uac00-\ud7a3]/.test(w) && w.length > 2 ? [w, w.slice(0, 2)] : [w]
    )
  );

const norm = (s: string): string => s.toLowerCase().replace(/[\s\p{P}]+/gu, "");
export const sameNote = (a: string, b: string): boolean => norm(a) === norm(b);

/** The notes worth their tokens for this request: pinned, purpose and rules first, then what shares words with it. */
export function relevantNotes(notes: MemoryNote[], request: string): MemoryNote[] {
  const want = words(request);
  const scored = notes
    .map((n) => {
      let hits = 0;
      for (const w of words(n.text)) if (want.has(w)) hits++;
      const always = n.pinned || n.kind === "purpose" || n.kind === "rule";
      return { n, score: (n.pinned ? 100 : 0) + (always ? 10 : 0) + hits };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.n.at - a.n.at);
  const out: MemoryNote[] = [];
  let chars = 0;
  for (const { n } of scored) {
    if (out.length >= MAX_GIVEN || chars + n.text.length > MAX_GIVEN_CHARS) continue;
    out.push(n);
    chars += n.text.length;
  }
  return out;
}
