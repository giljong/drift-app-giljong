import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { maskCommand, maskData } from "../../src/shared/secrets";
import { maskSecrets } from "../../src/shared/task-handoff";

const MAX_DETAIL = 4000;
type Row = Record<string, unknown>;
const rec = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
// Hidden before the signs are put in front: a file may hold signs of its own.
const lines = (mark: string, v: unknown): string[] => (typeof v === "string" && v ? maskSecrets(v).replace(/\n$/, "").split("\n").map((l) => `${mark} ${l}`) : []);

function childPath(base: string, file: string): string | undefined {
  const rel = path.relative(base, file);
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return;
  return rel;
}

// A Write may create the file and its parents. Resolve the nearest existing
// entry natively so a link is followed before any subsequent ".." is applied.
function realTarget(file: string): string | undefined {
  let existing = file;
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    const parent = path.dirname(existing);
    if (parent === existing || path.basename(existing) === "..") return;
    existing = parent;
  }
  return path.join(realpathSync.native(existing), file.slice(existing.length));
}

function displayPath(file: string, cwd?: string): string {
  if (!cwd || !path.isAbsolute(cwd) || !path.isAbsolute(file)) return file;
  try {
    const base = realTarget(cwd);
    const target = realTarget(file);
    const actual = base && target && childPath(base, target);
    if (!actual) return file;
    // A child process may report the real directory even when cwd is a link.
    if (file.split(path.sep).includes("..")) return actual;
    return childPath(cwd, file) ?? actual;
  } catch {
    // Inaccessible paths and broken links cannot be confirmed as local.
    return file;
  }
}

/** Kept only while a permission prompt is open. Some hooks omit the call ID. */
export type ToolCallRef = { id?: string; tool: string; input: Row };

export function toolCallRef(raw: unknown): ToolCallRef {
  const o = rec(raw);
  return { id: typeof o.tool_use_id === "string" ? o.tool_use_id : undefined, tool: String(o.tool_name ?? "?"), input: rec(o.tool_input) };
}

/**
 * What a tool call of Claude does, in words the user can judge: the command, or
 * the file with what changes in it. `target` is the part that carries a risk
 * (a file's new text may mention "rm -rf" without running it).
 */
export function toolCall(raw: unknown, cwd?: string): { tool: string; target: string; detail: string } {
  const { tool, input: i } = toolCallRef(raw);
  const field = ["command", "file_path", "notebook_path", "url", "query", "path"].find((k) => typeof i[k] === "string" && i[k]);
  const main = field ? (i[field] as string) : JSON.stringify(maskData(i));
  const target = field === "command" ? maskCommand(main) : maskSecrets(main);
  const isPath = field === "file_path" || field === "notebook_path" || field === "path";
  const heading = isPath ? maskSecrets(displayPath(main, cwd)) : target;
  const edits = Array.isArray(i.edits) ? i.edits.map(rec) : [i];
  const change = typeof i.command === "string" ? [] : [...edits.flatMap((e) => [...lines("-", e.old_string), ...lines("+", e.new_string)]), ...lines("+", i.content), ...lines("+", i.new_source)];
  const all = change.length ? `${heading}\n${maskSecrets(change.join("\n"))}` : heading;
  // Whoever allows it has to know that this is not all of it.
  const detail = all.length > MAX_DETAIL ? `${all.slice(0, MAX_DETAIL)}\n… (+${all.length - MAX_DETAIL})` : all;
  return { tool, target, detail };
}
