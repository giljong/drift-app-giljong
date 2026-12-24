/**
 * xterm.js 6.0 paints the whole screen once more after every scroll, to move the selection along,
 * and does so even when nothing is selected and when the terminal cannot be seen (that way skips
 * the pause of its render service). With several AI sessions writing, that was most of the
 * painting. Nothing selected before and nothing now: there is nothing to move.
 *
 * Touches xterm internals (_core._renderService). Re-check these names when upgrading past 6.0;
 * the patch does nothing if they are gone.
 */
import type { Terminal } from "@xterm/xterm";

type Place = [number, number] | undefined;
type RenderService = { handleSelectionChanged: (start: Place, end: Place, columns: boolean) => void };

export function installXtermPaintFix(term: Terminal): void {
  const rs = (term as unknown as { _core?: { _renderService?: RenderService } })._core?._renderService;
  if (typeof rs?.handleSelectionChanged !== "function") return;
  const paint = rs.handleSelectionChanged.bind(rs);
  let had = false;
  rs.handleSelectionChanged = (start, end, columns) => {
    const has = Boolean(start && end);
    if (has || had) paint(start, end, columns);
    had = has;
  };
}
