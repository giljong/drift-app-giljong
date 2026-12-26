import { describe, expect, it } from "vitest";
import { TypedLine } from "../src/shared/typed-line";

const after = (...keys: string[]): boolean => { const l = new TypedLine(); for (const k of keys) l.feed(k); return l.open; };

describe("what the user has begun to write in a terminal", () => {
  it.each([
    ["a word", true, ["h", "i"]],
    ["sent", false, ["hi", "\r"]],
    ["emptied with Ctrl+U or Ctrl+C", false, ["hi", "\x15"]],
    ["taken back letter by letter", false, ["한글", "\x7f", "\x7f"]],
    ["a word taken back", true, ["two words", "\x17"]],
    ["arrows, focus and mouse", false, ["\x1b[A", "\x1b[I", "\x1b[<0;3;4M", "\x1bOB"]],
    ["a second line", true, ["hi", "\x1b\r"]],
    ["a line that goes on after a backslash", true, ["hi\\", "\r"]],
    ["pasted with line breaks", true, ["\x1b[200~a\r\nb\r\n\x1b[201~"]],
    ["pasted and sent", false, ["\x1b[200~a\r\nb\x1b[201~", "\r"]],
  ] as const)("%s", (_n, open, keys) => expect(after(...keys)).toBe(open));
  it("an answer to a question is no text", () => {
    const l = new TypedLine();
    l.feed("y", true);
    expect(l.open).toBe(false);
  });
});
