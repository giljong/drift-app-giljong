import { readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { TaskSession } from "../../src/shared/task-core";

/** What Claude Code writes down about each of its open sessions, for its own list of them. */
export type ClaudeState = { status: "busy" | "waiting" | "idle"; dialog: boolean; at: number };

export function readClaudeState(text: string, sessionId: string): ClaudeState | null {
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    if (o.sessionId !== sessionId || (o.status !== "busy" && o.status !== "waiting" && o.status !== "idle")) return null;
    return { status: o.status, dialog: o.status === "waiting" && o.waitingFor === "dialog open", at: Number(o.statusUpdatedAt) || 0 };
  } catch {
    return null;
  }
}

/**
 * Not a documented file, so only a second source: hooks say when a turn begins and ends, but none
 * comes when it ends without an answer (the user keeps the model after a safeguard, or presses Esc).
 * Null: this version of the CLI tells nothing, and everything stays as the hooks say.
 */
export async function claudeState(s: TaskSession): Promise<ClaudeState | null> {
  if (s.agent !== "claude" || s.remote || !s.sessionId) return null;
  const home = s.configDir ? s.configDir.replace(/^~(?=[\\/]|$)/, os.homedir()) : path.join(os.homedir(), ".claude");
  const dir = path.join(home, "sessions");
  const names = await readdir(dir).catch(() => [] as string[]);
  const all = await Promise.all(names.filter((f) => /^\d+\.json$/.test(f)).map(async (f) => readClaudeState(await readFile(path.join(dir, f), "utf8").catch(() => ""), s.sessionId)));
  return all.reduce<ClaudeState | null>((a, b) => (b && (!a || b.at > a.at) ? b : a), null);
}

type Watched = { session: string; why?: string; state: ClaudeState | null; asked: boolean };
/**
 * What the state adds to what the hooks have told. `quiet`: how many looks in a row found it idle
 * since the same moment; the hook of a normal end is on its way for the first of them.
 */
export function missedByHooks({ session, why, state, asked }: Watched, quiet: number): "unanswered" | "dialog" | "working" | null {
  // An open approval has its own card, and is settled there or by the call it is about.
  if (!state || asked) return null;
  if (session === "working") return state.dialog ? "dialog" : state.status === "idle" && quiet >= 2 ? "unanswered" : null;
  // Before it has read its brief, idle says nothing.
  if (session !== "attention" || why === "start" || why === "submit" || why === "typing") return null;
  if (state.status === "busy") return "working";
  return state.status === "idle" && quiet >= 2 ? "unanswered" : null;
}
