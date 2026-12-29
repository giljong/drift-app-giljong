/** Widths the user drags. What was dragged is a wish: it is kept, and shown as far as there is room. */

/** What to keep after a drag. Against the end of the room in a small window nothing was decided about a large one. */
export function keptWidth(dragged: number, room: number, before: number): number {
  return dragged >= room && before > room ? before : Math.round(Math.min(dragged, room));
}

export function loadWidth(key: string): number {
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function saveWidth(key: string, width: number): void {
  try {
    localStorage.setItem(key, String(width));
  } catch {
    /* no storage */
  }
}
