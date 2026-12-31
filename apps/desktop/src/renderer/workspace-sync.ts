import type { TasksBridge } from "../../electron/preload";
import type { MemoryNote } from "../shared/memory";
import { MAX_NOTES, sameNote } from "../shared/memory";
import { projectKey, type ProjectSettings } from "../shared/task-core";

// Do not import policies, permissions, login choices or startup commands.
const fields = ["name", "memory", "worktree"] as const;
export const shared = ({ name, memory, worktree }: ProjectSettings) => ({ name, memory, worktree });
export type Baseline = {
  key: string;
  here: ReturnType<typeof shared>;
  there: ReturnType<typeof shared>;
  notes?: { local: string; remote: string; hash: string }[];
};

/** Keep only fingerprints in the pending request, never a second copy of note text. */
export async function fingerprint(note: MemoryNote): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([note.text, note.kind, !!note.pinned]));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), x => x.toString(16).padStart(2, "0")).join("");
}

type Side = Pick<TasksBridge, "state" | "memory" | "editMemory" | "saveSettings">;
export async function mergeProject(pc: Side, host: Side, local: string, dir: string, base: Baseline, valid: () => boolean): Promise<boolean> {
  const [here, there] = await Promise.all([pc.state(), host.state()]);
  const key = projectKey(here.settings.projects, local);
  const remote = there.settings.projects[dir];
  if (key !== base.key || !remote || !valid()) return false;
  const current = here.settings.projects[key] ?? {};
  const next = { ...current };
  let clean = true;
  const changes = fields.filter(k => remote[k] !== base.there[k] && remote[k] !== current[k]);
  for (const k of changes) {
    if (current[k] !== base.here[k] || typeof remote[k] !== (k === "name" ? "string" : "boolean")) { clean = false; continue; }
    Object.assign(next, { [k]: remote[k] });
  }
  if (changes.length && clean) {
    const saved = await pc.saveSettings({ ...here.settings, projects: { ...here.settings.projects, [key]: next } }, here.settings);
    if (changes.some(k => saved.projects[key]?.[k] !== next[k])) clean = false;
  }
  if (!base.notes) return clean;
  const incoming = await host.memory(dir);
  if (!valid() || incoming.length > MAX_NOTES) return false;
  let notes = await pc.memory(key);
  for (const note of incoming) {
    const before = base.notes.find(n => n.remote === note.id);
    const hash = await fingerprint(note);
    if (before?.hash === hash) continue;
    const mine = notes.find(n => n.id === before?.local);
    if (before && (!mine || await fingerprint(mine) !== before.hash)) { clean = false; continue; }
    if (!note.text.trim() || !valid()) return false;
    if (!before && notes.some(n => sameNote(n.text, note.text))) continue;
    const { text, kind } = note;
    // A host cannot pin new instructions on this machine or delete local notes.
    notes = await pc.editMemory(key, mine?.id ?? null, { text, kind });
    if (!notes.some(n => n.text === text && n.kind === kind)) clean = false;
  }
  return clean;
}
