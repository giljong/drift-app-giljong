import type { Terminal } from "@xterm/xterm";
import { asksToConfirm } from "../shared/confirm-screen.js";
import { createStrayKeys } from "../shared/stray-keys.js";

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "Tab"]);
const windowKeys = createStrayKeys();
const terminals = new Set<{ keys: ReturnType<typeof createStrayKeys> }>();
let told = 0;

/** Buttons and dialogs: Enter or Space that was on its way to another app when this window came up. */
export function guardWindowKeys(onRefused: () => void): void {
  window.addEventListener("focus", () => {
    windowKeys.appeared();
    for (const k of terminals) k.keys.appeared();
  });
  window.addEventListener("pointerdown", () => windowKeys.clicked(), true);
  window.addEventListener("keydown", (e) => {
    if ((e.key !== "Enter" && e.key !== " ") || e.metaKey || e.ctrlKey) return;
    const el = e.target as HTMLElement | null;
    // Terminals have their own rule (below). A space in a text field is text.
    if (el?.closest?.(".xterm")) return;
    if (e.key === " " && el?.closest?.("input, textarea, [contenteditable]")) return;
    if (!windowKeys.refuse()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    tell(onRefused);
  }, true);
}

function tell(onRefused: () => void): void {
  if (Date.now() - told < 4000) return;
  told = Date.now();
  onRefused();
}

/**
 * Terminals: only while the CLI in it asks to confirm something. Ordinary typing is never held back,
 * also right after switching to this window.
 */
export function guardTerminalKeys(term: Terminal, onRefused: () => void, opts: { startsCli?: boolean } = {}): { key: (e: KeyboardEvent) => boolean; data: (data: string) => boolean; dispose: () => void } {
  const keys = createStrayKeys();
  const own = { keys };
  terminals.add(own);
  let asking = false;
  /** What is typed before the CLI has drawn anything waits in the terminal and would answer its first question. */
  let starting = Boolean(opts.startsCli);
  let timer = 0;
  const read = (): boolean => {
    const buf = term.buffer.active;
    let screen = "";
    for (let i = 0; i < term.rows; i++) {
      const line = buf.getLine(buf.baseY + i);
      // A long line goes on in the next row.
      screen += (line?.isWrapped ? "" : "\n") + (line?.translateToString(true) ?? "");
    }
    if (starting && screen.trim()) starting = false;
    return asksToConfirm(screen);
  };
  const look = (): boolean => {
    const now = read();
    if (now && !asking) keys.appeared();
    asking = now;
    return now;
  };
  // At most four times a second while there is output, and only the visible lines.
  const parsed = term.onWriteParsed(() => {
    if (!timer) timer = window.setTimeout(() => { timer = 0; look(); }, 250);
  });
  let clickedAt = -Infinity;
  // The board hands the focus on a frame or two after the click that asked for it.
  const onFocus = (): void => { if (Date.now() - clickedAt > 400) keys.appeared(); };
  const onPointer = (e: PointerEvent): void => {
    if (!term.element?.contains(e.target as Node)) return;
    clickedAt = Date.now();
    keys.clicked();
  };
  term.textarea?.addEventListener("focus", onFocus);
  // On the window: the board keeps the first click on a card to itself.
  window.addEventListener("pointerdown", onPointer, true);
  return {
    /** False: the key goes no further. */
    key(e) {
      if (e.type !== "keydown" || MODIFIERS.has(e.key) || e.metaKey) return true;
      if (!look() && !starting) return true;
      if (!keys.refuse() && !starting) return true;
      e.preventDefault();
      tell(onRefused);
      return false;
    },
    // Answers of the terminal itself (cursor position, focus) start with ESC and always pass.
    data: (data) => data.startsWith("\x1b") || !((asking || starting) && keys.refusing()),
    dispose() {
      window.clearTimeout(timer);
      parsed.dispose();
      window.removeEventListener("pointerdown", onPointer, true);
      terminals.delete(own);
    },
  };
}
