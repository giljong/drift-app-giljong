import { maskSecrets } from "../../src/shared/task-handoff";

const MAX_DETAIL = 4000;
type Row = Record<string, unknown>;
const rec = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const lines = (mark: string, v: unknown): string[] => (typeof v === "string" && v ? v.replace(/\n$/, "").split("\n").map((l) => `${mark} ${l}`) : []);

/**
 * What a tool call of Claude does, in words the user can judge: the command, or
 * the file with what changes in it. `target` is the part that carries a risk
 * (a file's new text may mention "rm -rf" without running it).
 */
export function toolCall(raw: unknown): { tool: string; target: string; detail: string } {
  const o = rec(raw);
  const i = rec(o.tool_input);
  const main = [i.command, i.file_path, i.notebook_path, i.url, i.query, i.path].find((x) => typeof x === "string" && x) as string | undefined;
  const target = maskSecrets(main ?? JSON.stringify(i));
  const edits = Array.isArray(i.edits) ? i.edits.map(rec) : [i];
  const change = typeof i.command === "string" ? [] : [...edits.flatMap((e) => [...lines("-", e.old_string), ...lines("+", e.new_string)]), ...lines("+", i.content), ...lines("+", i.new_source)];
  const all = change.length ? `${target}\n${maskSecrets(change.join("\n"))}` : target;
  // Whoever allows it has to know that this is not all of it.
  const detail = all.length > MAX_DETAIL ? `${all.slice(0, MAX_DETAIL)}\n… (+${all.length - MAX_DETAIL})` : all;
  return { tool: String(o.tool_name ?? "?"), target, detail };
}
