/**
 * Whether something the user typed still stands in a session's input line. A message pasted there would become one
 * with it: the AI would get half a sentence of the user together with an instruction. Only the keys are known, not the
 * screen, so what cannot be told counts as "still there" until the line is sent or emptied.
 */
export class TypedLine {
  private text: string[] = [];
  private pasting = false;

  /** `asked`: a question is open. Keys pick an answer then, they write nothing. */
  feed(data: string, asked = false): void {
    for (let i = 0; i < data.length; ) {
      const rest = data.slice(i);
      if (rest.startsWith("\x1b[200~")) { this.pasting = true; i += 6; continue; }
      if (rest.startsWith("\x1b[201~")) { this.pasting = false; i += 6; continue; }
      if (this.pasting) { this.text.push(data[i++]!); continue; }
      // Shift+Enter adds a line; other sequences (arrows, focus, mouse) write nothing.
      if (rest.startsWith("\x1b\r") || rest.startsWith("\x1b\n")) { this.text.push("\n"); i += 2; continue; }
      const sequence = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O[A-Za-z]|\][^\x07\x1b]*(?:\x07|\x1b\\))/.exec(rest)?.[0];
      if (sequence) { i += sequence.length; continue; }
      // Alt+Backspace takes a word.
      if (rest.startsWith("\x1b\x7f")) { this.word(); i += 2; continue; }
      const c = data[i++]!;
      if (c === "\r" || c === "\n") {
        // A line that ends with "\" goes on in the next one.
        if (this.text.at(-1) === "\\") this.text.splice(-1, 1, "\n");
        else this.text = [];
      } else if (c === "\x03" || c === "\x15" || c === "\x04") this.text = [];
      else if (c === "\x7f" || c === "\b") this.text.pop();
      else if (c === "\x17") this.word();
      else if (c >= " " && !asked) this.text.push(c);
    }
  }
  private word(): void {
    while (this.text.length && /\s/.test(this.text.at(-1)!)) this.text.pop();
    while (this.text.length && !/\s/.test(this.text.at(-1)!)) this.text.pop();
  }
  get open(): boolean {
    return this.text.length > 0;
  }
}
