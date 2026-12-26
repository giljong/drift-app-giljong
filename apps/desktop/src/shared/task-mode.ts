/**
 * How the user wants a piece of work done. A mode is a set of rules for the one engine there is, not an
 * engine of its own: it can be changed at any time, and the conversation goes on.
 */
import type { TaskPolicy } from "./task-core";

export const TASK_MODES = [
  /** The AI answers, as in its own program: no rules, no report, no review. */
  "chat",
  /** One AI does it and reports; somebody else looks only where a mistake would be costly. */
  "quick",
  /** The lead may hand out parts; reviewed as the project is set up. */
  "team",
  /** As `team`, and every change is reviewed. */
  "careful",
] as const;
export type TaskMode = (typeof TASK_MODES)[number];
export const modeOf = (v: unknown): TaskMode | undefined => TASK_MODES.find((m) => m === v);

/**
 * What a mode changes about the rules of the project. Everything else stays as the user set it. Quick work is always
 * looked at where a mistake would be costly: that is what the mode promises.
 */
export function modePolicy(mode: TaskMode | undefined, base: TaskPolicy): TaskPolicy {
  if (mode === "quick") return { ...base, delegation: "off", qa: "risk" };
  if (mode === "careful") return { ...base, qa: "always" };
  return base;
}

/**
 * What an "allow for this task" covers: the same program with the same sub-command, or changes to files.
 * Empty: not offered. Text that is run as a program, output written to files and commands made from other
 * commands are always asked about; so is what lies outside `cwd` or usually holds passwords.
 */
export function grantsFor(tool: string, target: string, cwd = ""): string[] {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return ["edit"];
  if (tool !== "Bash") return [];
  const s = target.replace(/\s\d?>\s?\/dev\/null\b|\s2>&1\b/g, " ")
    // Printing lines is all this form can do; other scripts of sed can write files.
    .replace(/(^|[\s;|&])sed -n (["']?)[\d,]+p\2(?=\s|$)/g, "$1cat");
  if (!s.trim() || s.length > 2000 || /[`<>]|\$\(|\[hidden\]/.test(s)) return [];
  const out = new Set<string>();
  const loops = new Set([...s.matchAll(/\bfor (\w+) in\s/g)].map((m) => m[1]!));
  /** The value of a variable is not known here, unless a loop of this very command sets it. */
  const varies = (x: string): boolean => [...x.matchAll(/\$(\{?)(\w*)/g)].some((m) => m[1] || !loops.has(m[2]!));
  const near = (x: string): string => (!cwd ? x : x === cwd ? "." : x.replaceAll(`${cwd}/`, ""));
  for (const [q] of s.replace(/\\["'\\]/g, "_").matchAll(/"[^"]*"|'[^']*'/g)) {
    const x = near(q.slice(1, -1));
    if ((q[0] === '"' && varies(x)) || /^(~|\/\w)|(^|\/)\.\.(\/|$)/.test(x) || (!/\s/.test(x) && PRIVATE.test(x))) return [];
  }
  // Quoted text holds no operators; what stands in it does not matter for which program runs.
  const bare = s.replace(/\\["'\\]/g, "_").replace(/"[^"]*"|'[^']*'/g, (q) => (/^["'][\w./@:-]+["']$/.test(q) ? q.slice(1, -1) : "_"));
  if (/["']/.test(bare)) return [];
  if (bare.split(/[\s;|&]+/).map((x) => near(x.replace(/\\/g, ""))).some((x) => varies(x) || OUTSIDE.test(x) || PRIVATE.test(x))) return [];
  for (const piece of bare.split(/&&|\|\||[;|&\n]/)) {
    // A loop does what stands in it, once for each word.
    if (/^\s*(for \w+ in\s.*|done\s*)$/.test(piece)) continue;
    const part = piece.replace(/^\s*(do|then)\s+/, "");
    const w = part.trim().split(/\s+/).filter(Boolean).map(near);
    if (!w.length) continue;
    const name = w[0]!;
    if (!/^[\w./-]+$/.test(name) || RUNS_ANYTHING.test(name.split("/").at(-1)!)) return [];
    if (name === "cd") { if (/(^|\/)\.\.(\/|$)|^[~/$]/.test(w[1] ?? "")) return []; continue; }
    if (name === "find" && /-(exec|execdir|ok|okdir|delete|fprint\w*|fls)\b/.test(part)) return [];
    if (/^(sed|perl|awk|gawk)$/.test(name)) return [];
    // A few of the readers can write to a file or start a program when told to.
    if (/^(sort|tree|rg)$/.test(name) && /(^|\s)(-[a-zA-Z]*o|--output|--pre)/.test(part)) return [];
    if (READS.test(name)) { out.add(`run:${name}`); continue; }
    // What it does stands in the words after it: `git status`, `npm run lint`, `node build.js`. Programs that are
    // not known here (cp, curl, …) do something else with every other word, so they are asked about each time.
    const words = w.slice(1).filter((x) => !x.startsWith("-"));
    const what = words[0] ?? "";
    if (/(^|\s)--(output|exec|config|ext-diff)\b/.test(part)) return [];
    const only = /^(node --(check|test)|python3? -m (pytest|unittest))(?=\s|$)/.exec(w.join(" "))?.[1];
    // How it does it is part of what was allowed: `eslint` is not `eslint --fix`.
    const flags = (from: number): string[] => w.slice(from).filter((x) => x.startsWith("-") && x !== "--").sort();
    if (only) { out.add(`run:${[only, ...flags(only.split(" ").length)].join(" ")}`); continue; }
    if (CHECKERS.test(name)) { out.add(`run:${[name, ...flags(1)].join(" ")}`); continue; }
    if (w[1]?.startsWith("-") || !what || /^_|_$/.test(what) || !Object.hasOwn(SUB, name) || !SUB[name]!.test(what)) return [];
    if (/^(run|run-script)$/.test(what) && MANAGER.test(name) && (!words[1] || /^_|_$/.test(words[1]))) return [];
    // More words are more to do for some: another target, or what a script is told. Files are what it is done to.
    const more = TARGETS.test(name) ? words.slice(1) : MANAGER.test(name) || /^(node|python3?)$/.test(name) ? words.slice(1).filter((x, i) => (!i && /^(run|run-script)$/.test(what)) || !/[/.]/.test(x)) : [];
    if (words.some((x) => x.includes("::"))) return [];
    out.add(`run:${[name, what, ...more, ...flags(2)].join(" ")}`);
  }
  return [...out];
}
/** Programs whose words are a program again. */
const RUNS_ANYTHING = /^(ba|z|da|k|fi)?sh$|^(eval|exec|source|\.|sudo|su|doas|env|xargs|parallel|watch|ssh|osascript|tee|dd|crontab|launchctl|open|start|kill|pkill|killall|docker|podman|kubectl|terraform|aws|gcloud|az|psql|mysql|sqlite3|mongosh?|redis-cli)$/;
/** Words that lead out of the folder: `../x`, `/etc/x`, `~/x`, `--file=/x`, `HEAD:../x`; not `main..next`. */
const OUTSIDE = /(^|[=:,{]|^-\w)(~|\/(?!dev\/null$)|\.\.(\/|$|[},]))|\/\.\.(\/|$|[},])/;
/** Files that usually hold passwords and keys, and names that could be one. */
const PRIVATE = /(^|[/=:,{])(\.env(?!\.(example|sample|template)$)|\.(npmrc|netrc|pgpass|ssh|aws|gnupg|docker|kube)(\/|$)|\.git-credentials|id_(rsa|ed25519|ecdsa|dsa)|\.[\w-]*[*?[])|\.(pem|key|p12|pfx|jks|keystore)$|(^|\/)(credentials|secrets?)(\.\w+)?$/i;
const TARGETS = /^(make|\.\/gradlew)$/;
const CHECKERS = /^(pytest|vitest|jest|tsc|eslint)$/;
const MANAGER = /^(npm|pnpm|yarn|bun)$/;
const SCRIPT = /^[\w./@-]+\.\w+$/;
const PACKAGES = /^(run|run-script|test|build|lint|typecheck|ci|ls|outdated)$/;
/** Of these programs the sub-commands (or the script) that do the same thing whatever follows them. */
const SUB: Record<string, RegExp> = {
  git: /^(status|log|diff|show|add|commit|fetch|rev-parse|ls-files|blame)$/,
  npm: PACKAGES, pnpm: PACKAGES, yarn: PACKAGES, bun: PACKAGES,
  npx: /^(tsc|vitest|jest|eslint|prettier)$/,
  cargo: /^(build|test|check|clippy|fmt)$/, go: /^(build|test|vet|fmt)$/, make: /^[a-z][\w-]*$/, "./gradlew": /^[a-zA-Z:]+$/,
  node: SCRIPT, python: SCRIPT, python3: SCRIPT,
};
const READS = /^(ls|cat|head|tail|wc|grep|rg|find|pwd|echo|printf|sort|cut|tr|diff|stat|file|du|tree|which|date|jq|true|test|basename|dirname|realpath)$/;
/** Every part of the call was allowed before, and nothing about it needs a look. */
export const isGranted = (grants: readonly string[] | undefined, asked: readonly string[]): boolean => Boolean(asked.length) && asked.every((g) => grants?.includes(g));
