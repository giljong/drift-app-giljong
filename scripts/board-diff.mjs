/**
 * Which cards of an earlier board are gone, and why. Reads only; prints ids and states, never titles, folders or words.
 *   node scripts/board-diff.mjs <earlier board.json> <drift data folder of now>
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const [before, now] = process.argv.slice(2);
if (!before || !now) throw new Error("Usage: node scripts/board-diff.mjs <earlier board.json> <drift data folder>");
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const was = read(before).cards ?? [];
const is = new Set((read(path.join(now, "board.json")).cards ?? []).map((c) => c.id));
const file = path.join(now, "tasks", "state.json");
const tasks = existsSync(file) ? (read(file).tasks ?? []) : [];

const gone = was.filter((c) => !is.has(c.id));
console.log(`before ${was.length}, now ${is.size}, gone ${gone.length}`);
for (const c of gone) {
  const t = tasks.find((x) => x.sessions?.some((s) => s.cardId === c.id));
  const last = t?.sessions.at(-1);
  // The rule of the app (shouldRestoreSession in tasks-ui.ts): only the last session of an unfinished lead comes back at a start.
  const kept = t && t.role === "lead" && !["done", "failed", "cancelled"].includes(t.status) && last.cardId === c.id && !last.endedAt && !t.hold;
  const why = c.kind !== "claude" ? "not an AI card: closed by hand, or lost" : t && !kept ? `put away: session of ${t.id} (${t.status})` : t ? `CHECK: ${t.id} (${t.status}) should have kept it` : c.id.startsWith("task-") ? "put away: its task was deleted" : "CHECK: opened by hand and belongs to no task";
  console.log(`${c.kind} ${c.id}  ${why}`);
}
