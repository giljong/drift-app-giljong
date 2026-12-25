/**
 * The crew and the lights on cards move without end, and what they animate (SVG parts, shadows,
 * gradients) is painted anew for every frame: 60 times a second, seen or not. Here they share one
 * slower clock, and what nobody can see stands still. Their CSS stays as it is.
 */
const ENDLESS = /^(cr_|crew_halo$|claude-unseen-glow$|minimap-unseen-glow$|claude-running-orbit$|motion-spin$|tk-pulse$|mcp-pulse$|git-pulse$|flow-pulse$|flow-wire-dash$|claude-recent-pulse$)/;
const FRAME_MS = 1000 / 12;
/** Another app is in front: still alive at a glance. */
const BACK_FRAME_MS = 1000 / 5;
const LOOK_MS = 500;

export function calmMotion(): void {
  /** Animation → moment its time 0 was. */
  const own = new Map<CSSAnimation, number>();
  let shown: CSSAnimation[] = [];
  let looked = -Infinity;
  let timer = 0;
  let adopting = false;

  function adopt(): void {
    adopting = false;
    const now = performance.now();
    for (const a of document.getAnimations()) {
      if (own.has(a as CSSAnimation) || !(a instanceof CSSAnimation) || !ENDLESS.test(a.animationName)) continue;
      const at = Number(a.currentTime ?? 0);
      a.pause();
      own.set(a, now - at);
    }
    looked = -Infinity;
    if (!timer) tick();
  }

  function look(now: number): void {
    looked = now;
    shown = [];
    const seen = new Map<Element, boolean>();
    for (const a of own.keys()) {
      const el = (a.effect as KeyframeEffect | null)?.target;
      if (!el?.isConnected || a.playState === "idle") {
        own.delete(a);
        continue;
      }
      let is = seen.get(el);
      if (is === undefined) {
        is = el.checkVisibility({ visibilityProperty: true }) && onScreen(el);
        seen.set(el, is);
      }
      if (is) shown.push(a);
    }
  }

  function tick(): void {
    timer = 0;
    // Hidden or minimised: `unseen` (main process) or the page itself knows. Both wake it again.
    if (document.hidden || document.documentElement.classList.contains("unseen") || !own.size) return;
    const now = performance.now();
    if (now - looked >= LOOK_MS) look(now);
    for (const a of shown) a.currentTime = now - own.get(a)!;
    timer = window.setTimeout(tick, !shown.length ? LOOK_MS : document.hasFocus() ? FRAME_MS : BACK_FRAME_MS);
  }

  const wake = (): void => {
    if (!timer) tick();
  };
  document.addEventListener("animationstart", (e) => {
    if (adopting || !ENDLESS.test(e.animationName)) return;
    adopting = true;
    queueMicrotask(adopt);
  }, true);
  document.addEventListener("visibilitychange", wake);
  new MutationObserver(wake).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
}

function onScreen(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight) return false;
  // Cards are cut off at the edge of the board.
  const stage = el.closest(".board-stage")?.getBoundingClientRect();
  return !stage || (r.right >= stage.left && r.bottom >= stage.top && r.left <= stage.right && r.top <= stage.bottom);
}
