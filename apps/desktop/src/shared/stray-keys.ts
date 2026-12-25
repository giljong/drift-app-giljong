/**
 * Keys meant for another place: the user types, and at that moment this window comes to the front or
 * a question appears. Such a key must not answer "trust this folder?" or press a button.
 *
 * A key counts as meant only when what it answers had been there, in front of the user, for a moment
 * without typing, or when the user clicked it. Once one key got through, the rest follow at once.
 */
export const SETTLE_MS = 1000;

export function createStrayKeys(now: () => number = Date.now) {
  /** The window or the field got the focus, or the question appeared. */
  let since = -Infinity;
  let refused = -Infinity;
  return {
    /** Something new came in front of the user. */
    appeared(): void { since = now(); },
    /** The user clicked on it: what follows is meant. */
    clicked(): void { since = refused = -Infinity; },
    /** Asked once for every key press. A refused key makes the moment start again. */
    refuse(): boolean {
      if (now() - Math.max(since, refused) >= SETTLE_MS) return false;
      refused = now();
      return true;
    },
    /** A key was refused just now: what the terminal makes of it (IME text) goes the same way. */
    refusing: (): boolean => now() - refused < 120,
  };
}
