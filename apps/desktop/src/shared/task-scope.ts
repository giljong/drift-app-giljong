/**
 * Whose changes are these? A folder is measured as a whole, but other tasks and people work in it too,
 * and an AI may work in a repository next to the one it was started in.
 */
import type { TreeSnapshot } from "./task-core";

const slash = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");
const isAbs = (p: string): boolean => /^([a-zA-Z]:)?[\\/]/.test(p);

/** `rel` from `top`, as one path. Both use forward slashes. */
export function joined(top: string, rel: string): string {
  const abs = isAbs(rel);
  if (abs && !/(^|[\\/])\.\.?([\\/]|$)/.test(rel)) return slash(rel);
  const out = abs ? [slash(rel).split("/")[0]!] : slash(top).split("/");
  for (const part of slash(rel).split("/").slice(abs ? 1 : 0)) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}
/** Without steps that lead nowhere: `src/../../lib/a.py` is `../lib/a.py`. */
function plain(p: string): string {
  if (isAbs(p)) return joined("", p);
  const out: string[] = [];
  for (const part of slash(p).split("/")) {
    if (part === ".." && out.length && out.at(-1) !== "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/") || (p ? "." : "");
}
export const within = (dir: string, f: string): boolean => f === slash(dir) || f.startsWith(`${slash(dir)}/`);

export type Scope = {
  /** Where the paths start (the repository's root, or the folder). */
  top: string;
  /** The folder the task was given. */
  dir: string;
  before: TreeSnapshot;
  now: TreeSnapshot;
  /** Files and folders its reports name. */
  named: string[];
  /** Folders of other tasks, and of parts whose work is not merged yet. */
  others: string[];
  /** Repositories its reports spoke of before: a review of one is about all of it. */
  repos?: string[];
  /** Files that earlier rounds were about. */
  seen?: string[];
};
export type Scoped = {
  files: string[];
  /** Repositories that changed too, but that no report of the task speaks of. */
  left: string[];
  /** Repositories its reports speak of, also where nothing has changed so far. */
  spoken: string[];
};

/** The repository a path is in; "" = the folder itself. */
export const repoOf = (s: Pick<TreeSnapshot, "repos">, f: string): string =>
  Object.keys(s.repos ?? {}).filter((r) => f === r || f.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0] ?? "";

export function scopeOf(all: string[], s: Scope): Scoped {
  const at = (f: string): string => joined(s.top, f);
  const theirs = s.others.filter((d) => !within(d, slash(s.dir)));
  const names = s.named.map(plain).filter(Boolean);
  const places = names.map((n) => (isAbs(n) ? [n] : [joined(s.dir, n), joined(s.top, n)]));
  /** Names that are the path of something of the task already. */
  const exact = new Set(names.filter((_, i) => [...all, ...(s.seen ?? [])].some((f) => { const r = repoOf(s.now, f); return !own(r) && places[i]!.some((p) => within(p, at(f))); })));
  function own(r: string): boolean { return s.now.repos?.[r]?.kind === "ignored" || s.now.repos?.[r]?.kind === "loose"; }
  const says = (f: string): boolean =>
    names.some((n, i) => {
      if (isAbs(n)) return within(n, at(f)) || at(f) === n;
      if (n.startsWith("../")) return within(places[i]![0]!, at(f));
      const r = repoOf(s.now, f);
      // The folder of a repository is no bare name.
      if (r && places[i]!.includes(at(r))) return true;
      if (own(r) && exact.has(n)) return places[i]!.some((p) => within(p, at(f)));
      // A bare name says too little: every repository has a README.
      return f === n || (n.includes("/") && (f.endsWith(`/${n}`) || f.includes(`/${n}/`) || f.startsWith(`${n}/`)));
    });
  /** With its whole path: where the same file also lies in somebody else's folder, its end alone is not enough. */
  const saysWhere = (f: string): boolean => places.some((ps) => ps.some((p) => within(p, at(f))));
  const groups = new Map<string, string[]>();
  for (const f of all) {
    if (theirs.some((d) => within(d, at(f))) && !saysWhere(f)) continue;
    const r = repoOf(s.now, f);
    groups.set(r, [...(groups.get(r) ?? []), f]);
  }
  const spoken = new Set([...groups].filter(([, fs]) => fs.some(says)).map(([r]) => r));
  const heard = new Set(spoken);
  for (const r of Object.keys(s.now.repos ?? {})) if (names.some((n, i) => !(own(r) && exact.has(n)) && places[i]!.some((p) => within(at(r), p)))) heard.add(r);
  // Work next to its folder counts when it says so, or when that place is new. Work in it always does,
  // except where it names some repositories of many: then the rest is most likely somebody else's.
  const keep = (r: string): boolean => {
    if (spoken.has(r) || (r && s.repos?.includes(r))) return true;
    const it = s.now.repos?.[r];
    if (r.startsWith("..") || (s.now.git && r && (it?.linked || !s.now.inner))) return s.before.repos !== undefined && !(r in s.before.repos);
    // One that merely lies within is its own project: only a submodule belongs to what is around it.
    if (s.now.git && r && it?.kind === "ignored") return false;
    if (s.now.git && r && it?.kind === "loose") return Boolean(s.before.inner) && !(r in (s.before.repos ?? {}));
    return s.now.git || !spoken.size;
  };
  const files = [...groups].flatMap(([r, fs]) => (keep(r) ? fs : [])).sort();
  // The other worktrees of a repository change all the time; they matter when nothing else did.
  return { files, left: [...groups.keys()].filter((r) => !keep(r) && (!files.length || !r.startsWith(".."))).sort(), spoken: [...heard].filter(Boolean).sort() };
}

/** Whether something may have changed there without being seen: in the folder, or a repository in it. */
export const cutSomewhere = (s: TreeSnapshot): boolean => Boolean(s.cut) || Object.entries(s.repos ?? {}).some(([r, x]) => x.cut && !x.linked && !r.startsWith(".."));

/** The version a review was made of, in words git knows. */
export type Version = { repo: string; branch: string; head: string; dirty: number };
export function versionsOf(now: TreeSnapshot, files: string[]): Version[] {
  const one = (repo: string, s: TreeSnapshot): Version => ({ repo, branch: s.branch ?? "", head: s.head, dirty: Object.keys(s.files).length });
  const repos = [...new Set(files.map((f) => repoOf(now, f)))].sort();
  return repos.flatMap((r) => (r ? (now.repos?.[r] ? [one(r, now.repos[r])] : []) : now.git ? [one("", now)] : []));
}
