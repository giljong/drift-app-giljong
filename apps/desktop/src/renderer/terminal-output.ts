/**
 * Terminal output to xterm. The focused terminal gets every chunk at once;
 * the others are redrawn at most ~30 times a second, so several busy cards
 * don't use up the frame time that typing and board movement need.
 */
const FLUSH_MS = 33;

export type TerminalOutput = {
  push: (tabId: string, data: string) => void;
  forget: (tabId: string) => void;
};

export function createTerminalOutput(deps: {
  write: (tabId: string, data: string) => void;
  isFocused: (tabId: string) => boolean;
}): TerminalOutput {
  const held = new Map<string, { chunks: string[]; timer: ReturnType<typeof setTimeout> }>();

  function take(tabId: string): string {
    const h = held.get(tabId);
    if (!h) return "";
    clearTimeout(h.timer);
    held.delete(tabId);
    return h.chunks.join("");
  }

  function flush(tabId: string): void {
    const data = take(tabId);
    if (data) deps.write(tabId, data);
  }

  return {
    push(tabId, data) {
      if (deps.isFocused(tabId)) {
        deps.write(tabId, take(tabId) + data);
        return;
      }
      const h = held.get(tabId);
      if (h) h.chunks.push(data);
      else held.set(tabId, { chunks: [data], timer: setTimeout(() => flush(tabId), FLUSH_MS) });
    },
    forget: (tabId) => void take(tabId),
  };
}
