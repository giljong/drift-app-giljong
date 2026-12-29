import { keptWidth, loadWidth, saveWidth } from "./pane-width.js";

/**
 * Width grip for a drawer docked to the right of the board (inbox preview,
 * Pickle). Dragging the grip resizes the drawer; the width is saved per drawer.
 */
export function attachDrawerResize(host: HTMLElement, grip: HTMLElement, storageKey: string): void {
  const MIN = 380;
  const stored = loadWidth(storageKey);
  if (stored >= MIN) host.style.width = `${stored}px`;
  grip.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    grip.setPointerCapture(ev.pointerId);
    const parent = host.parentElement!.getBoundingClientRect();
    let to = 0;
    const move = (e: PointerEvent) => {
      // pointerup을 놓친 경우(창 밖에서 뗌 등) 버튼이 안 눌려 있으면 끝낸다
      if ((e.buttons & 1) === 0) {
        end();
        return;
      }
      to = Math.round(Math.max(MIN, parent.right - e.clientX));
      host.style.width = `${to}px`;
    };
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", end);
      grip.removeEventListener("pointercancel", end);
      grip.removeEventListener("lostpointercapture", end);
      if (grip.hasPointerCapture(ev.pointerId)) grip.releasePointerCapture(ev.pointerId);
      // A click on the grip decides nothing.
      if (!to) return;
      const kept = keptWidth(to, host.offsetWidth, loadWidth(storageKey));
      host.style.width = `${kept}px`;
      saveWidth(storageKey, kept);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
    grip.addEventListener("lostpointercapture", end);
  });
}
