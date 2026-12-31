/**
 * Names of files that come from another computer. They are judged for every system at once, because a project goes on
 * from one to the next: what is harmless on Linux may be a setting of Git, a device or another file elsewhere.
 */
export type NameFault = "empty" | "outside" | "git" | "characters" | "reserved" | "ending" | "collision" | "too_long";

const DEVICE_RE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;
/** As a file system that ignores case, invisible characters and the way accents are written sees it. */
const plain = (s: string): string => s.normalize("NFKC").replace(/\p{Cf}/gu, "").toLowerCase();
export { plain as receivedNameKey };

export function faultOfName(name: string): NameFault | null {
  if (!name) return "empty";
  if (name.length > 1000 || name.split("/").some((p) => new TextEncoder().encode(p).length > 255)) return "too_long";
  // A drive, another data stream and the separator of Windows are all said with characters no name needs.
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f\\:]/.test(name)) return "characters";
  if (name.startsWith("/")) return "outside";
  for (const part of name.split("/")) {
    if (!part) return "empty";
    if (part === "." || part === "..") return "outside";
    const bare = plain(part).replace(/[. ]+$/, "");
    if (bare === ".git" || /^git~\d+$/.test(bare)) return "git";
    if (!bare) return "outside";
    if (/[. ]$/.test(part)) return "ending";
    if (DEVICE_RE.test(part.split(".")[0]!.trimEnd())) return "reserved";
  }
  return null;
}

/** The first of them that may not come in. `there`: names that are here already, which a new one must not turn into. */
export function faultOfNames(names: readonly string[], there: readonly string[] = []): { name: string; fault: NameFault } | null {
  /** Folded path → how it is written; folders end with a slash. */
  const seen = new Map<string, string>();
  const steps = (name: string): string[] => name.split("/").map((_p, i, all) => all.slice(0, i + 1).join("/") + (i < all.length - 1 ? "/" : ""));
  for (const n of there) for (const s of steps(n)) seen.set(plain(s.replace(/\/$/, "")), s);
  const once = new Set<string>();
  for (const name of names) {
    const fault = faultOfName(name);
    if (fault) return { name, fault };
    if (once.has(name)) return { name, fault: "collision" };
    once.add(name);
    for (const s of steps(name)) {
      const key = plain(s.replace(/\/$/, ""));
      const other = seen.get(key);
      // Also a file where a folder of the same name is, and the other way round.
      if (other !== undefined && other !== s) return { name, fault: "collision" };
      seen.set(key, s);
    }
  }
  return null;
}

/** What runs, or changes what runs, without being opened as a program. Not complete: a file that is not named here is not safe for that. */
const INFLUENCE = [
  /(^|\/)\.git(attributes|modules|ignore)$/, /(^|\/)\.husky\//, /(^|\/)package\.json$/, /(^|\/)\.npmrc$/, /(^|\/)\.vscode\//, /(^|\/)\.idea\//, /(^|\/)\.claude\//, /(^|\/)\.codex\//,
  /(^|\/)\.cursor\//, /(^|\/)\.gemini\//, /(^|\/)\.mcp\.json$/, /(^|\/)(CLAUDE|AGENTS|GEMINI)\.md$/i, /^\.github\/(workflows|actions)\//, /(^|\/)\.gitlab-ci\.yml$/, /(^|\/)(Makefile|Dockerfile|\.envrc|lefthook\.ya?ml|\.pre-commit-config\.yaml)$/,
];
export const influences = (names: readonly string[]): string[] => names.filter((n) => INFLUENCE.some((r) => r.test(n)));

/** Beside the file of the same name: `a/plan.md` → `a/plan (서버).md`. */
export function besideName(name: string, host: string, taken: (n: string) => boolean): string {
  const at = name.lastIndexOf("/") + 1;
  const base = name.slice(at);
  const dot = base.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ""];
  const from = host.replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, "").trim().slice(0, 40) || "host";
  for (let i = 1; ; i++) {
    const next = `${name.slice(0, at)}${stem} (${from}${i > 1 ? ` ${i}` : ""})${ext}`;
    if (!taken(next)) return next;
  }
}
