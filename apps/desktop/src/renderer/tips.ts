/**
 * One tooltip for the whole window. The system's own comes after a second and a half, small and in another style, so
 * nobody waits for it on a menu of icons. Whatever has a `title` is shown by this instead: soon, readable, and also
 * when an icon is reached with the keyboard.
 */
const DELAY = 400;
/** A menu of icons only: its names are the way to read it. */
const DELAY_RAIL = 60;
/** Going from one to the next, the second one comes at once. */
const WARM = 500;

export type Side = "right" | "below" | "above";
type Box = { left: number; top: number; right: number; bottom: number };

/** Where it stands: beside the rail, else below; above when there is no room, and never over the edge. */
export function tipPlace(at: Box, w: number, h: number, win: { w: number; h: number }, beside: boolean): { x: number; y: number; side: Side } {
  const fit = (v: number, size: number, max: number): number => Math.max(8, Math.min(v, max - size - 8));
  if (beside && at.right + 10 + w + 8 <= win.w) return { x: at.right + 10, y: fit((at.top + at.bottom - h) / 2, h, win.h), side: "right" };
  const x = fit((at.left + at.right - w) / 2, w, win.w);
  return at.bottom + 8 + h + 8 <= win.h ? { x, y: at.bottom + 8, side: "below" } : { x, y: fit(at.top - 8 - h, h, win.h), side: "above" };
}

export function mountTips(doc: Document = document): void {
  const tip = doc.createElement("div");
  tip.className = "tip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  doc.body.append(tip);
  let on: HTMLElement | null = null;
  let text = "";
  let timer = 0;
  let watch = 0;
  let left = 0;

  let named = false;
  const show = (): void => {
    if (!on?.isConnected || !text) return drop();
    tip.textContent = text;
    tip.hidden = false;
    const p = tipPlace(on.getBoundingClientRect(), tip.offsetWidth, tip.offsetHeight, { w: window.innerWidth, h: window.innerHeight }, Boolean(on.closest(".rail")));
    tip.dataset.side = p.side;
    tip.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`;
    // What it belongs to may be drawn anew under the pointer.
    window.clearInterval(watch);
    watch = window.setInterval(() => { if (!on?.isConnected || !on.getClientRects().length) drop(); }, 300);
  };
  function drop(): void {
    window.clearTimeout(timer);
    window.clearInterval(watch);
    // Its title was taken away only so that the system does not show a second one.
    if (on && text && !on.hasAttribute("title")) on.setAttribute("title", text);
    // With its title back it has its name again, also when that changes.
    if (on && named) on.removeAttribute("aria-label");
    named = false;
    if (!tip.hidden) left = Date.now();
    tip.hidden = true;
    on = null;
    text = "";
  }
  const take = (el: HTMLElement, wait: number): void => {
    if (el === on) return;
    drop();
    on = el;
    text = el.getAttribute("title")!.trim();
    if (!text) return void (on = null);
    named = !el.hasAttribute("aria-label") && (el.matches("input, textarea, select") || !el.textContent?.trim());
    if (named) el.setAttribute("aria-label", text);
    el.removeAttribute("title");
    timer = window.setTimeout(show, Date.now() - left < WARM ? 0 : wait);
  };

  doc.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch" || e.buttons) return;
    const el = (e.target as Element).closest?.<HTMLElement>("[title]");
    if (el && !(on && el.contains(on) && on.contains(e.target as Node))) take(el, el.closest(".rail") ? DELAY_RAIL : DELAY);
    else if (on && !on.contains(e.target as Node)) drop();
  });
  doc.addEventListener("pointerleave", drop);
  doc.addEventListener("focusin", (e) => {
    const el = e.target as HTMLElement;
    // A button that says it in words needs no second one while somebody tabs through.
    if (el.matches?.("[title]:focus-visible") && !el.textContent?.trim() && !el.matches("input, textarea, select")) take(el, 0);
    else if (on && on !== el) drop();
  });
  doc.addEventListener("focusout", drop);
  for (const type of ["pointerdown", "wheel", "keydown"] as const) doc.addEventListener(type, drop, { capture: true, passive: true });
  window.addEventListener("blur", drop);
}
