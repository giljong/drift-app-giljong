import { isGeminiModel } from "../shared/gemini-models.js";

/**
 * Reads a Gemini card's terminal output for two things its hooks don't report:
 * - no answer yet long after a prompt. An overloaded model leaves the CLI
 *   retrying behind "Thinking..." for minutes with no error on screen.
 * - the model the CLI confirms after `/model set`.
 */

/** Prefix of every Gemini answer. The window title uses it too, so titles are stripped first. */
const ANSWER_MARK = "\u2726";
const TAIL = 400;

/** Drop window titles (OSC) and styling (CSI), keeping an unfinished sequence at the end. */
export function plainTerminalText(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?>=]*[ -/]*[@-~]/g, "")
    .replace(/\x1b(?:[=>78]|[()][0-9A-B])/g, "");
}

type State = {
  tail: string;
  slow: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};

export function createGeminiWatch(opts: {
  slowMs: number;
  onSlow: (cardId: string, slow: boolean) => void;
  onModel: (cardId: string, model: string) => void;
}) {
  const cards = new Map<string, State>();
  const get = (cardId: string): State => {
    let s = cards.get(cardId);
    if (!s) cards.set(cardId, (s = { tail: "", slow: false, timer: null }));
    return s;
  };

  function settle(cardId: string): void {
    const s = cards.get(cardId);
    if (!s) return;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    if (s.slow) {
      s.slow = false;
      opts.onSlow(cardId, false);
    }
  }

  return {
    /** A hook from the card's CLI. Only a new prompt starts the wait; any other ends it. */
    noteHook(cardId: string, event: string): void {
      settle(cardId);
      if (event !== "BeforeAgent") return;
      const s = get(cardId);
      s.tail = "";
      s.timer = setTimeout(() => {
        s.timer = null;
        s.slow = true;
        opts.onSlow(cardId, true);
      }, opts.slowMs);
    },
    noteOutput(cardId: string, data: string): void {
      const s = get(cardId);
      const text = plainTerminalText(s.tail + data);
      const model = [...text.matchAll(/Model set to ([a-z0-9.-]+)(?=[^a-z0-9.-])/g)].at(-1)?.[1];
      if (isGeminiModel(model)) opts.onModel(cardId, model);
      const waiting = s.timer !== null || s.slow;
      // Unfinished escape sequences stay in the tail and complete with the next chunk.
      // A tail that was already read must not report the same thing twice.
      s.tail = model ? "" : text.slice(-TAIL);
      // A half-received title still holds its mark: leave it out.
      if (waiting && text.replace(/\x1b[^]*$/, "").includes(ANSWER_MARK)) settle(cardId);
    },
    /** The turn was cancelled. */
    settle,
    isSlow: (cardId: string): boolean => cards.get(cardId)?.slow ?? false,
    unwatch(cardId: string): void {
      const s = cards.get(cardId);
      if (s?.timer) clearTimeout(s.timer);
      cards.delete(cardId);
    },
  };
}
