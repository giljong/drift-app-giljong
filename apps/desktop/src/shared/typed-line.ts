/**
 * Whether something the user typed still stands in a session's input line. A message pasted there would become one
 * with it: the AI would get half a sentence of the user together with an instruction. Only the keys are known, not the
 * screen, so what cannot be told counts as "still there" until the line is sent or emptied.
 */
const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export class TypedLine {
  private text: string[] = [];
  /** How much of it stands behind the cursor. */
  private right = 0;
  /** Typed while the terminal asked something: an answer, or already the next line. */
  private side: string[] = [];
  private pasting = false;

  private put(c: string): void {
    this.text.splice(this.text.length - this.right, 0, c);
  }
  /** Takes away what stands from `from` up to the cursor. */
  private cut(from: number): void {
    const at = this.text.length - this.right;
    this.text.splice(Math.max(0, from), at - Math.max(0, from));
  }
  private clear(): void {
    this.text = [];
    this.side = [];
    this.right = 0;
  }

  /** `asked`: a question is open. Keys pick an answer then; what was typed before it stays where it is. */
  feed(data: string, asked = false): void {
    for (let i = 0; i < data.length; ) {
      const rest = data.slice(i, i + 64);
      if (rest.startsWith("\x1b[200~")) { this.pasting = true; i += 6; continue; }
      if (rest.startsWith("\x1b[201~")) { this.pasting = false; i += 6; continue; }
      const c = String.fromCodePoint(data.codePointAt(i)!);
      if (this.pasting) { if (asked) this.side.push(c); else this.put(c); i += c.length; continue; }
      // Shift+Enter adds a line.
      if (rest.startsWith("\x1b\r") || rest.startsWith("\x1b\n")) { if (!asked) this.put("\n"); i += 2; continue; }
      const sequence = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O[A-Za-z]|\][^\x07\x1b]*(?:\x07|\x1b\\))/.exec(data.slice(i))?.[0];
      if (sequence) { if (!asked) this.move(sequence); i += sequence.length; continue; }
      // Alt+Backspace takes a word.
      if (rest.startsWith("\x1b\x7f")) { if (!asked) this.word(); i += 2; continue; }
      i += c.length;
      if (asked) this.answer(c);
      else this.key(c);
    }
  }
  private answer(c: string): void {
    // Sent or refused with the question. Whether anything of it stays is not known until then.
    // Escape takes back the answer, and leaves what was begun before the question.
    if (c === "\r" || c === "\n" || c === "\x1b") this.side = [];
    else if (c === "\x7f" || c === "\b") this.side.pop();
    else if (c >= " ") this.side.push(c);
  }
  private key(c: string): void {
    const at = this.text.length - this.right;
    if (c === "\r" || c === "\n") {
      // A line that ends with "\" goes on in the next one.
      if (this.text[at - 1] === "\\") this.text[at - 1] = "\n";
      else this.clear();
    } else if (c === "\x03" || c === "\x04") this.clear();
    else if (c === "\x7f" || c === "\b") {
      if (!this.text.length) this.side.pop();
      // One key takes a whole letter, also one that is made of several signs.
      else this.cut(at - [...([...letters.segment(this.text.slice(Math.max(0, at - 24), at).join(""))].at(-1)?.segment ?? "")].length);
    } else if (c === "\x15") {
      this.side = [];
      this.cut(this.text.lastIndexOf("\n", at - 1) + 1);
    } else if (c === "\x17") this.word();
    else if (c === "\x0b") { this.text.splice(at); this.right = 0; }
    else if (c === "\x01") this.right = this.text.length;
    else if (c === "\x05") this.right = 0;
    else if (c >= " ") this.put(c);
  }
  private move(s: string): void {
    if (/^\x1b(?:\[|O)D$/.test(s)) this.right = Math.min(this.text.length, this.right + 1);
    else if (/^\x1b(?:\[|O)C$/.test(s)) this.right = Math.max(0, this.right - 1);
    else if (/^\x1b(?:\[|O)H$/.test(s)) this.right = this.text.length;
    else if (/^\x1b(?:\[|O)F$/.test(s)) this.right = 0;
  }
  private word(): void {
    const at = this.text.length - this.right;
    let from = at;
    while (from && /\s/.test(this.text[from - 1]!)) from--;
    while (from && !/\s/.test(this.text[from - 1]!)) from--;
    this.cut(from);
  }
  get open(): boolean {
    // One key was the answer itself.
    return this.text.some((c) => c.trim() !== "") || (this.side.length > 1 && !/^\d+$/.test(this.side.join("")));
  }
}
