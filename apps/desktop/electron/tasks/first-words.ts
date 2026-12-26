import { createHash } from "node:crypto";
import type { Task, TaskSession } from "../../src/shared/task-core";

/** Tells the message a conversation began with from any other, without keeping it; however a terminal broke its lines. */
export const markOfWords = (text: string): string => createHash("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 32);

/** Of a session: noted when it began, or for a chat of a version that did not note it, the words of the chat. */
export const markOfSession = (t: Pick<Task, "mode" | "goal" | "sessions"> | undefined, s: Pick<TaskSession, "first" | "startedAt">): string | undefined =>
  s.first ?? (t?.mode === "chat" && t.sessions[0]?.startedAt === s.startedAt ? markOfWords(t.goal) : undefined);
