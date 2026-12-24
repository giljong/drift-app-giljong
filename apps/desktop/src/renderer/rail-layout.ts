/**
 * Left rail layout: which tabs sit on the rail, which live in the "…" popover,
 * and in what order. Tabs are dragged (press + move) to reorder or to move
 * between the rail and the popover; the layout is saved per device.
 *
 * Rail buttons are static markup in main.ts (they carry badges and ids other
 * code relies on), so applying a layout only reorders/hides those nodes.
 * Popover items are built here.
 */
import { icons } from "./icons.js";
import { t } from "./i18n.js";

export type RailNavId =
  | "team"
  | "inbox"
  | "sessions"
  | "projects"
  | "files"
  | "flows"
  | "automations"
  | "journal"
  | "meetings"
  | "tasks";

type Def = { id: RailNavId; icon: (size?: number) => string; label: string; i18n?: string };

const DEFS: Def[] = [
  { id: "tasks", icon: icons.list, label: "Tasks", i18n: "nav.tasks" },
  { id: "team", icon: icons.users, label: "Team tasks", i18n: "nav.team" },
  { id: "inbox", icon: icons.inbox, label: "수신함" },
  { id: "sessions", icon: icons.server, label: "Sessions", i18n: "nav.sessions" },
  { id: "projects", icon: icons.bot, label: "Projects", i18n: "nav.projects" },
  { id: "files", icon: icons.folder, label: "Files", i18n: "nav.files" },
  { id: "flows", icon: icons.flow, label: "Flows", i18n: "nav.flows" },
  { id: "automations", icon: icons.schedule, label: "Automations", i18n: "nav.automations" },
  { id: "journal", icon: icons.notebook, label: "Journal", i18n: "nav.journal" },
  { id: "meetings", icon: icons.mic, label: "Meetings", i18n: "nav.meetings" },
];

export type RailLayout = { rail: RailNavId[]; more: RailNavId[] };

export const DEFAULT_LAYOUT: RailLayout = {
  rail: ["team", "inbox", "sessions", "projects", "files"],
  more: ["flows", "automations", "journal", "meetings"],
};

/** Personal AI workspace: same tabs, tasks first and the team inbox tucked away. */
export const PERSONAL_LAYOUT: RailLayout = {
  rail: ["tasks", "sessions", "projects", "files"],
  more: ["team", "inbox", "flows", "automations", "journal", "meetings"],
};

export type WorkMode = "team" | "personal";
const MODES: Record<WorkMode, { key: string; base: RailLayout }> = {
  team: { key: "drift.railLayout", base: DEFAULT_LAYOUT },
  personal: { key: "drift.railLayout.personal", base: PERSONAL_LAYOUT },
};
const MIME = "text/x-drift-nav";

/** Valid saved layout, with unknown ids dropped and missing tabs put back where they default to. */
export function normalizeLayout(raw: unknown, base: RailLayout = DEFAULT_LAYOUT): RailLayout {
  const known = new Set<string>([...base.rail, ...base.more]);
  const seen = new Set<string>();
  const pick = (v: unknown): RailNavId[] => {
    if (!Array.isArray(v)) return [];
    const out: RailNavId[] = [];
    for (const x of v) {
      if (typeof x === "string" && known.has(x) && !seen.has(x)) {
        seen.add(x);
        out.push(x as RailNavId);
      }
    }
    return out;
  };
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rail = pick(r.rail);
  const more = pick(r.more);
  for (const id of base.rail) if (!seen.has(id)) (seen.add(id), rail.push(id));
  for (const id of base.more) if (!seen.has(id)) (seen.add(id), more.push(id));
  return { rail, more };
}

/** Moves `id` to `index` in `to` (index counted after removing it from wherever it was). */
export function moveTab(
  layout: RailLayout,
  id: RailNavId,
  to: "rail" | "more",
  index: number
): RailLayout {
  const rail = layout.rail.filter((x) => x !== id);
  const more = layout.more.filter((x) => x !== id);
  const list = to === "rail" ? rail : more;
  list.splice(Math.max(0, Math.min(index, list.length)), 0, id);
  return { rail, more };
}

function loadLayout(mode: WorkMode): RailLayout {
  const { key, base } = MODES[mode];
  try {
    const raw = localStorage.getItem(key);
    return normalizeLayout(raw ? JSON.parse(raw) : null, base);
  } catch {
    return normalizeLayout(null, base);
  }
}

function saveLayout(mode: WorkMode, layout: RailLayout): void {
  try {
    localStorage.setItem(MODES[mode].key, JSON.stringify(layout));
  } catch {
    /* storage unavailable — layout just won't persist */
  }
}

export type RailController = {
  /** Re-highlight the "…" button and popover items for the current tab. */
  sync: () => void;
  closeMore: () => void;
  /** Unread/missed count for a tab; shown on its button and summed on "…" when it sits in the popover. */
  setBadge: (id: RailNavId, n: number) => void;
  /** Each mode keeps its own tab order. */
  setMode: (mode: WorkMode) => void;
  has: (id: RailNavId) => boolean;
};

export function mountRailLayout(deps: {
  group: HTMLElement;
  moreBtn: HTMLElement;
  pop: HTMLElement;
  /** Current tab id, or "settings" while the settings modal is open. */
  getActive: () => string;
  go: (id: RailNavId) => void;
  mode?: WorkMode;
}): RailController {
  const { group, moreBtn, pop } = deps;
  let mode: WorkMode = deps.mode ?? "team";
  let layout = loadLayout(mode);
  let dragging: RailNavId | null = null;
  const badges = new Map<RailNavId, number>();

  const railBtn = (id: RailNavId) =>
    group.querySelector<HTMLElement>(`.rail-btn[data-nav="${id}"]`);
  const popItem = (id: RailNavId) =>
    pop.querySelector<HTMLElement>(`.rail-more-item[data-nav-more="${id}"]`);

  // Popover items
  for (const d of DEFS) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "rail-more-item";
    el.setAttribute("role", "menuitem");
    el.dataset.navMore = d.id;
    el.innerHTML = `${d.icon(15)}<span${d.i18n ? ` data-i18n="${d.i18n}"` : ""}>${d.i18n ? t(d.i18n) : d.label}</span><span class="rail-more-count hidden"></span>`;
    el.addEventListener("click", () => deps.go(d.id));
    pop.append(el);
  }

  function apply(): void {
    const potomon = group.querySelector<HTMLElement>("#rail-potomon");
    for (const id of layout.rail) {
      const b = railBtn(id);
      if (!b) continue;
      b.classList.remove("rail-off");
      group.insertBefore(b, potomon);
    }
    for (const id of layout.more) railBtn(id)?.classList.add("rail-off");
    for (const id of layout.more) {
      const it = popItem(id);
      if (it) (it.classList.remove("rail-off"), pop.append(it));
    }
    for (const id of layout.rail) popItem(id)?.classList.add("rail-off");
    for (const d of DEFS) {
      if (layout.rail.includes(d.id) || layout.more.includes(d.id)) continue;
      railBtn(d.id)?.classList.add("rail-off");
      popItem(d.id)?.classList.add("rail-off");
    }
    updateBadges();
    sync();
  }

  function updateBadges(): void {
    let more = 0;
    for (const d of DEFS) {
      const n = badges.get(d.id) ?? 0;
      const label = n > 99 ? "99+" : String(n);
      const rb = railBtn(d.id)?.querySelector<HTMLElement>(".rail-btn-badge");
      if (rb) {
        rb.textContent = label;
        rb.classList.toggle("hidden", n === 0);
      }
      const pc = popItem(d.id)?.querySelector<HTMLElement>(".rail-more-count");
      if (pc) {
        pc.textContent = label;
        pc.classList.toggle("hidden", n === 0);
      }
      if (layout.more.includes(d.id)) more += n;
    }
    const mb = moreBtn.querySelector<HTMLElement>(".rail-btn-badge");
    if (mb) {
      mb.textContent = more > 99 ? "99+" : String(more);
      mb.classList.toggle("hidden", more === 0);
    }
  }

  function sync(): void {
    const active = deps.getActive();
    moreBtn.classList.toggle("active", layout.more.includes(active as RailNavId));
    for (const d of DEFS) popItem(d.id)?.classList.toggle("active", d.id === active);
  }

  function closeMore(): void {
    pop.classList.add("hidden");
    moreBtn.setAttribute("aria-expanded", "false");
  }

  function openMore(): void {
    const r = moreBtn.getBoundingClientRect();
    pop.style.left = `${Math.round(r.right + 8)}px`;
    pop.style.bottom = `${Math.round(window.innerHeight - r.bottom)}px`;
    pop.classList.remove("hidden");
    moreBtn.setAttribute("aria-expanded", "true");
  }

  moreBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (pop.classList.contains("hidden")) openMore();
    else closeMore();
  });
  document.addEventListener("mousedown", (e) => {
    if (dragging) return;
    if (!pop.contains(e.target as Node) && !moreBtn.contains(e.target as Node)) closeMore();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMore();
  });

  // ── Drag & drop ──

  function clearMarks(): void {
    document
      .querySelectorAll(".rail-drop-before, .rail-drop-after")
      .forEach((el) => el.classList.remove("rail-drop-before", "rail-drop-after"));
  }

  /** Insert position among `items` for pointer Y, ignoring the dragged tab itself. */
  function slot(
    items: HTMLElement[],
    idOf: (el: HTMLElement) => string | undefined,
    y: number
  ): { index: number; ref: HTMLElement | null; before: boolean } {
    const others = items.filter((el) => idOf(el) !== dragging);
    for (let i = 0; i < others.length; i++) {
      const r = others[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return { index: i, ref: others[i], before: true };
    }
    return { index: others.length, ref: others[others.length - 1] ?? null, before: false };
  }

  const railItems = () =>
    [...group.querySelectorAll<HTMLElement>(".rail-btn[data-nav]")].filter(
      (el) => !el.classList.contains("rail-off") && el.id !== "rail-potomon"
    );
  const popItems = () =>
    [...pop.querySelectorAll<HTMLElement>(".rail-more-item")].filter(
      (el) => !el.classList.contains("rail-off")
    );

  const idFromEvent = (e: DragEvent): RailNavId | null => {
    if (dragging) return dragging;
    const v = e.dataTransfer?.getData(MIME);
    return DEFS.some((d) => d.id === v) ? (v as RailNavId) : null;
  };

  function onDragStart(e: DragEvent): void {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-nav],[data-nav-more]");
    const id = (el?.dataset.nav ?? el?.dataset.navMore) as RailNavId | undefined;
    if (!el || !id || !DEFS.some((d) => d.id === id)) return;
    dragging = id;
    e.dataTransfer?.setData(MIME, id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    el.classList.add("rail-dragging");
  }

  function onDragEnd(): void {
    dragging = null;
    suppressClick = false;
    disarm();
    clearMarks();
    document.querySelectorAll(".rail-dragging").forEach((el) => el.classList.remove("rail-dragging"));
    // The popover was only opened to receive the drop.
    if (popenedByDrag) closeMore();
    popenedByDrag = false;
  }

  // A tab becomes draggable only after being held for a moment, so ordinary
  // clicks (and sloppy ones) never start a drag.
  const HOLD_MS = 300;
  const HOLD_SLOP = 5;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let armed: HTMLElement | null = null;
  let suppressClick = false;

  function disarm(): void {
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = null;
    if (armed) {
      armed.draggable = false;
      armed.classList.remove("rail-armed");
      armed = null;
    }
  }

  function onPointerDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>(
      ".rail-btn[data-nav], .rail-more-item"
    );
    const id = el?.dataset.nav ?? el?.dataset.navMore;
    if (!el || !id || !DEFS.some((d) => d.id === id)) return;
    disarm();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const cancel = (ev: MouseEvent) => {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > HOLD_SLOP) stop();
    };
    const stop = () => {
      if (!armed) disarm();
      window.removeEventListener("mousemove", cancel, true);
      window.removeEventListener("mouseup", stop, true);
    };
    window.addEventListener("mousemove", cancel, true);
    window.addEventListener("mouseup", stop, true);
    holdTimer = setTimeout(() => {
      holdTimer = null;
      window.removeEventListener("mousemove", cancel, true);
      el.draggable = true;
      el.classList.add("rail-armed");
      armed = el;
      suppressClick = true;
    }, HOLD_MS);
  }

  group.addEventListener("mousedown", onPointerDown);
  pop.addEventListener("mousedown", onPointerDown);
  // Releasing after a long hold (without dragging) must not also navigate.
  const swallowClick = (e: Event) => {
    if (!suppressClick) return;
    suppressClick = false;
    e.preventDefault();
    e.stopPropagation();
  };
  group.addEventListener("click", swallowClick, true);
  pop.addEventListener("click", swallowClick, true);
  window.addEventListener("mouseup", () => {
    // Click (if any) fires right after mouseup; clear the flag afterwards.
    setTimeout(() => {
      suppressClick = false;
      if (armed && !dragging) disarm();
    }, 0);
  });

  let popenedByDrag = false;
  group.addEventListener("dragstart", onDragStart);
  pop.addEventListener("dragstart", onDragStart);
  document.addEventListener("dragend", onDragEnd);

  group.addEventListener("dragover", (e) => {
    if (!idFromEvent(e)) return;
    e.preventDefault();
    clearMarks();
    const s = slot(railItems(), (el) => el.dataset.nav, e.clientY);
    s.ref?.classList.add(s.before ? "rail-drop-before" : "rail-drop-after");
  });
  group.addEventListener("drop", (e) => {
    const id = idFromEvent(e);
    if (!id) return;
    e.preventDefault();
    const s = slot(railItems(), (el) => el.dataset.nav, e.clientY);
    commit(moveTab(layout, id, "rail", s.index));
  });

  moreBtn.addEventListener("dragenter", (e) => {
    if (!idFromEvent(e)) return;
    if (pop.classList.contains("hidden")) {
      openMore();
      popenedByDrag = true;
    }
  });
  moreBtn.addEventListener("dragover", (e) => {
    if (!idFromEvent(e)) return;
    e.preventDefault();
  });
  moreBtn.addEventListener("drop", (e) => {
    const id = idFromEvent(e);
    if (!id) return;
    e.preventDefault();
    commit(moveTab(layout, id, "more", layout.more.length));
  });

  pop.addEventListener("dragover", (e) => {
    if (!idFromEvent(e)) return;
    e.preventDefault();
    clearMarks();
    const s = slot(popItems(), (el) => el.dataset.navMore, e.clientY);
    s.ref?.classList.add(s.before ? "rail-drop-before" : "rail-drop-after");
  });
  pop.addEventListener("drop", (e) => {
    const id = idFromEvent(e);
    if (!id) return;
    e.preventDefault();
    const s = slot(popItems(), (el) => el.dataset.navMore, e.clientY);
    commit(moveTab(layout, id, "more", s.index));
  });

  function commit(next: RailLayout): void {
    layout = next;
    saveLayout(mode, layout);
    clearMarks();
    apply();
  }

  apply();

  return {
    sync,
    closeMore,
    setBadge(id, n) {
      badges.set(id, n);
      updateBadges();
    },
    setMode(next) {
      if (next === mode) return;
      mode = next;
      layout = loadLayout(mode);
      closeMore();
      apply();
    },
    has: (id) => layout.rail.includes(id) || layout.more.includes(id),
  };
}
