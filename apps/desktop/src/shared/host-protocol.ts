/**
 * What a Drift on a computer with a screen and a Drift host on another one say to each other, over one stream (ssh or
 * wsl.exe, standard input and output). One JSON object a line. Both sides read this file; neither trusts the other's.
 */

/** The first number changes when something means another thing than before, the second when there is more of it. */
export const HOST_PROTOCOL = { major: 1, minor: 0 };
/** Longest line. A file goes in pieces (`FILE_PIECE`), a list of tasks fits many times. */
export const MAX_LINE = 32 * 1024 * 1024;
export const FILE_PIECE = 256 * 1024;

export type Version = { major: number; minor: number };
export type HostHello = {
  t: "hello"; protocol: Version; app: string;
  /** `id` stays with the data folder; `run` is a new one each time the host starts. */
  host: { id: string; name: string; run: string };
  ledger: string;
  now: number;
  /** What this host can do that not every version can. */
  features: string[];
  /** Goes on when nobody is connected, as far as the host could find out. */
  stays: "yes" | "no" | "unknown";
  /** How the run before this one ended. */
  before?: { ended: "stopped" | "crashed" | "rebooted"; at: number };
};
export type ClientHello = { t: "hello"; protocol: Version; app: string; client: { id: string; name: string } };
export type ToHost = ClientHello | { t: "call"; id: number; channel: string; args: unknown[] };
export type ToClient = HostHello | { t: "answer"; id: number; value?: unknown; error?: string } | { t: "event"; channel: string; payload: unknown } | { t: "refused"; error: string };

/** `basic`: only what never changes its form (BASIC_CHANNELS). `update`: who is behind. */
export function fitOf(mine: Version, other: Version): { level: "all" | "basic"; update?: "host" | "desktop" } {
  if (mine.major !== other.major) return { level: "basic", update: other.major < mine.major ? "host" : "desktop" };
  return { level: "all", ...(other.minor < mine.minor ? { update: "host" as const } : {}) };
}
export const cleanVersion = (v: unknown): Version | null => {
  const o = v as Version | null;
  return o && Number.isInteger(o.major) && Number.isInteger(o.minor) && o.major > 0 && o.minor >= 0 ? { major: o.major, minor: o.minor } : null;
};

/** Their form stays as it is in every version. */
export const BASIC_CHANNELS: ReadonlySet<string> = new Set(["host:summary", "host:stop-task", "tasks:requests", "host:shutdown"]);

/** What the host does of what a window can ask for. Everything else is refused, whatever a later version adds. */
export const TASK_CHANNELS: ReadonlySet<string> = new Set([
  "state", "sessions", "create", "decide", "version-text", "memory", "memory-edit", "act", "instruct", "requests", "preview", "servers", "server-log",
  "resources", "handoff", "take-proposal", "set-project", "edit", "remove", "settings", "changes", "change-diff", "activity", "usage", "evidence", "share-preview",
].map((x) => `tasks:${x}`));
export const HOST_CHANNELS: ReadonlySet<string> = new Set([
  "summary", "stop-task", "shutdown", "check", "folders", "term-watch", "term-leave", "term-take", "term-beat", "term-free", "term-type", "term-resize",
  "file-begin", "file-piece", "file-end", "file-read", "output", "project-import", "project-result", "mobile", "mobile-act",
].map((x) => `host:${x}`));
/** Asked for with a number, they are done once. Without one the host does not take them. */
export const NUMBERED: ReadonlySet<string> = new Set(["tasks:create", "tasks:instruct", "tasks:handoff"]);
export const NUMBERED_ACTS: ReadonlySet<string> = new Set(["retry", "recheck", "fix"]);

export type HostSummary = { tasks: Array<{ id: string; title: string; status: string; at: number }>; busy: number };

/** Lines out of a stream of pieces. A line that is too long ends the connection: `onError`. */
export function lineReader(onLine: (o: Record<string, unknown>) => void, onError: (why: string) => void, max = MAX_LINE): (piece: string) => void {
  let parts: string[] = [];
  let size = 0;
  let over = false;
  return (piece) => {
    if (over) return;
    let from = 0;
    for (;;) {
      const at = piece.indexOf("\n", from);
      const part = at < 0 ? piece.slice(from) : piece.slice(from, at);
      size += part.length;
      if (size > max) { over = true; parts = []; return onError("line_too_long"); }
      if (part) parts.push(part);
      if (at < 0) return;
      const line = parts.join("");
      parts = [];
      size = 0;
      from = at + 1;
      if (!line.trim()) continue;
      let o: unknown;
      try { o = JSON.parse(line); } catch { over = true; return onError("not_json"); }
      if (!o || typeof o !== "object" || Array.isArray(o)) { over = true; return onError("not_json"); }
      onLine(o as Record<string, unknown>);
      if (over) return;
    }
  };
}
export const lineOf = (o: ToHost | ToClient): string => `${JSON.stringify(o)}\n`;
