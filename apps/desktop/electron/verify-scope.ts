import { lstat, readFile } from "node:fs/promises";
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
  const workspace = dir === root && scripts.test === "npm run test -w @drift/desktop && npm run test -w @drift/server";
  if (!workspace && !jest && scripts.test !== "vitest run" && scripts.test !== "vitest") return commands;

  // In this repository no test and no program reads these. Elsewhere a test may, so there they keep the full run.
  const prose = (f: string): boolean => workspace && /^(?:docs\/workspace\/)?[\w.-]+\.md$/.test(f);
  const paths = [...new Set(files.map(f => f.replace(/\\/g, "/")))].filter(f => !prose(f)).sort();
  if (!paths.length) return commands;
  if (paths.join(" ").length > 4000 || paths.some(f =>
    !/^[a-zA-Z0-9_][\w./-]*\.[cm]?[jt]sx?$/.test(f) ||
    f.split("/").some(part => !part || part.startsWith(".") || /^(node_modules|dist|build|coverage)$/i.test(part)) ||
    /(?:^|[./_-])(?:config|setup|teardown|global|polyfills?|mocks?|fixtures?|d)(?:[./_-]|$)/i.test(f)
  )) return commands;
  if (workspace) {
    // Only scope the exact, opt-in workspace script. Cross-cutting and dynamic
    // entry points, hooks, deletions and unknown workspaces keep the root gate.
    // So does the team client: the server's tests run it against a real server.
    if (!paths.every(f => /^apps\/desktop\/(?:test\/.+\.test|electron\/(?!team\/).+|src\/renderer\/.+)\.tsx?$/.test(f)
      && !/(?:^|\/)(?:main|index|preload|engine|i18n|bootstrap|shared|common|core)(?:[./-]|$)/i.test(f))) return commands;
    const desktop = path.join(root, "apps/desktop");
    try {
      const child = JSON.parse(await readFile(path.join(desktop, "package.json"), "utf8"));
      const run = child.scripts;
      if (child.name !== "@drift/desktop" || run.test !== "vitest run" || run["test:related"] !== "vitest related --run"
        || run.pretest || run.posttest || run["pretest:related"] || run["posttest:related"]) return commands;
      if (!(await Promise.all(paths.map(async f => (await lstat(path.join(root, f))).isFile()))).every(Boolean)) return commands;
    } catch { return commands; }
    const args = paths.map(f => f.slice("apps/desktop/".length)).join(" ");
    return commands.map(c => c === "npm test" ? "npm run test:related -w @drift/desktop -- " + args : c);
  }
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

export function requiresFullCheck(text: string): boolean {
  // A prohibition on publishing does not request a release check.
  const request = text.replace(/(?:공개\s*)?릴리스(?:\s*및\s*배포)?(?:는|를|은)?\s*(?:별도 지시 전까지\s*)?(?:진행하지 않|하지 않|금지)/g, "")
    .replace(/\b(?:do not|don't|no)\s+release\b/gi, "");
  return /전체\s*(?:회귀\s*)?(?:검사|검증|테스트)|릴리스|main(?:에|으로)?\s*(?:병합|머지)|배포(?:를|는)?\s*(?:진행|실행|해|하|전|준비|요청|예정)|배포\s*$|\b(?:full (?:regression|test|check|suite)|release|deploy|merge (?:to|into) main)\b/i.test(request);
}
