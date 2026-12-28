import { lstat } from "node:fs/promises";
import path from "node:path";
import type { CheckOptions } from "../src/shared/task-core";

/** Only forward simple relative paths to a known runner through npm's shell.
 * Preserve lifecycle hooks, arbitrary scripts and all non-test gates verbatim. */
export async function selectVerifyCommands(
  commands: string[], pkg: unknown, dir: string, root: string, options: CheckOptions
): Promise<string[]> {
  const { files, full, fresh } = options;
  if (full || fresh || !files?.length || files.length > 64 || !commands.includes("npm test")) return commands;
  const scripts = (pkg as { scripts?: Record<string, unknown> } | null)?.scripts;
  if (!scripts || scripts.pretest || scripts.posttest) return commands;
  const jest = scripts.test === "jest";
  if (!jest && scripts.test !== "vitest run" && scripts.test !== "vitest") return commands;

  const paths = [...new Set(files.map(f => f.replace(/\\/g, "/")))].sort();
  if (paths.join(" ").length > 4000 || paths.some(f =>
    !/^[a-zA-Z0-9_][\w./-]*\.[cm]?[jt]sx?$/.test(f) ||
    f.split("/").some(part => !part || part.startsWith(".") || /^(node_modules|dist|build|coverage)$/i.test(part)) ||
    /(?:^|[./_-])(?:config|setup|teardown|global|polyfills?|mocks?|fixtures?|d)(?:[./_-]|$)/i.test(f)
  )) return commands;
  const tests = paths.every(f => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f));
  // "vitest run related" would treat "related" as a filename filter.
  if (!tests && scripts.test === "vitest run") return commands;
  if (!tests && !paths.every(f => f.startsWith("src/") && !/\.(test|spec)\./.test(f))) return commands;
  const local = paths.map(f => path.relative(dir, path.resolve(root, f)).split(path.sep).join("/"));
  if (local.some(f => !/^[\w]/.test(f) || f.includes(":"))) return commands;
  try {
    if (!(await Promise.all(local.map(async f => (await lstat(path.join(dir, f))).isFile()))).every(Boolean)) return commands;
  } catch {
    return commands;
  }
  const flags = jest ? (tests ? "--runTestsByPath" : "--findRelatedTests")
    : tests ? "" : "related --run";
  const test = ["npm test --", flags, ...local].filter(Boolean).join(" ");
  return commands.map(c => c === "npm test" ? test : c);
}
