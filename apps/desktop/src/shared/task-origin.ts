/**
 * A personal task made from a team request keeps an eye on that request: it can
 * be rewritten, withdrawn or taken on by someone else while the AI works.
 * Only reads what the inbox already loaded; nothing is sent.
 */
import type { OriginChange, TaskOrigin } from "./task-core";

export type RequestNow = {
  id: string;
  at: number;
  text: string;
  /** Who said last that they took it on. */
  handled?: { by: string; at: number } | null;
};

export type RequestList = {
  requests: RequestNow[];
  /** Channels that were read without an error; the others say nothing. */
  channels: string[];
  me: string;
  /** How long the server keeps a request. */
  keepMs: number;
  /** Requests the other side says are not there any more: known, not concluded from their absence. */
  gone?: string[];
};

/** Request text without the file's front matter, as it is given to the AI. */
export const requestText = (parts: Array<{ text: string }>): string =>
  parts.map((p) => p.text.replace(/^---[\s\S]*?---\s*/, "").trim()).join("\n\n");

const same = (a: string, b: string): boolean => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/** News about the request, or null when there is none the user has not seen. */
export function originNews(origin: TaskOrigin, list: RequestList, now: number, open: boolean): OriginChange | null {
  const req = list.requests.find((r) => r.id === origin.entryId);
  const known = origin.change;
  // An issue of another service is asked for by its number: only a clear "not there" says that it is gone.
  if (!req && origin.kind === "ext") return open && list.gone?.includes(origin.entryId) && known?.kind !== "withdrawn" && origin.seen !== "withdrawn" ? { kind: "withdrawn", at: now } : null;
  if (!req) {
    const channels = origin.channel.split(",").map((c) => c.trim()).filter(Boolean);
    const readable = origin.team ? list.channels.includes(origin.team.workspaceId) : channels.every((c) => list.channels.includes(c));
    // Requests also disappear by age; that is no withdrawal.
    const young = origin.at !== undefined && now - origin.at < list.keepMs - 3_600_000;
    if (!open || !readable || !young || known?.kind === "withdrawn" || origin.seen === "withdrawn") return null;
    return { kind: "withdrawn", at: now };
  }
  if (origin.text !== undefined && !same(req.text, origin.text)) {
    return known?.kind === "changed" && same(known.text, req.text) ? null : { kind: "changed", at: req.at, text: req.text };
  }
  const h = req.handled;
  if (open && h && h.by && h.by !== list.me && h.at > (origin.takenAt ?? 0)) {
    const mark = `taken:${h.by}`;
    if (origin.seen === mark || (known?.kind === "taken" && known.by === h.by)) return null;
    return { kind: "taken", at: h.at, by: h.by };
  }
  return null;
}

/** Marks a result file, so that an inbox does not offer it as new work. */
export const RESULT_MARK = "<!-- drift-task:";
export const isTaskResult = (text: string): boolean => text.includes(RESULT_MARK);
