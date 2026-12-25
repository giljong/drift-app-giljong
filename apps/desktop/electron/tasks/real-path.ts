import { lstatSync, readlinkSync } from "node:fs";
import path from "node:path";

/**
 * Where a path leads, step by step as the system goes: ".." after a link is the parent of what
 * the link leads to. The last parts need not exist. "" when the links go in circles.
 */
export function leadsTo(file: string, from = process.cwd()): string {
  const given = path.isAbsolute(file) ? file : `${from}${path.sep}${file}`;
  const split = (p: string): string[] => p.split(process.platform === "win32" ? /[\\/]+/ : "/").filter((x) => x && x !== ".");
  let root = path.parse(given).root;
  let at = root;
  const rest = split(given.slice(root.length));
  for (let links = 0; rest.length; ) {
    const part = rest.shift()!;
    if (part === "..") {
      at = path.dirname(at);
      continue;
    }
    const next = path.join(at, part);
    if (!lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) {
      at = next;
      continue;
    }
    if (++links > 40) return "";
    const aim = readlinkSync(next);
    if (path.isAbsolute(aim)) {
      root = path.parse(aim).root;
      at = root;
      rest.unshift(...split(aim.slice(root.length)));
    } else rest.unshift(...split(aim));
  }
  return at;
}
