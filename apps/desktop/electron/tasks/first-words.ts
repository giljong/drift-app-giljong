import { createHash } from "node:crypto";

/** Tells the message a conversation began with from any other, without keeping it; however a terminal broke its lines. */
export const markOfWords = (text: string): string => createHash("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 32);
