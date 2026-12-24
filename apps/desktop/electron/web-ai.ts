/**
 * Claude ↔ board web card control (MCP `web_*` tools).
 *
 * Claude Code (in a Claude card) calls the Drift MCP server, which posts to
 * the hook server → `handleTool` here. We drive the web card's guest
 * webContents directly: DOM snapshot via executeJavaScript, trusted input via
 * sendInputEvent / insertText, screenshots via capturePage.
 *
 * The renderer owns the board, so card lookup / opening / the AI cursor and
 * confirmation dialogs go through `ask` / `tell` (IPC to the main window).
 */
import { nativeImage, webContents as allWebContents, type NativeImage, type WebContents } from "electron";

export type WebAiCard = {
  cardId: string;
  title: string;
  url: string;
  webContentsId: number | null;
  aiAllowed: boolean;
  sourceCardId?: string;
};

export type WebAiResult = {
  text?: string;
  image?: { data: string; mimeType: string };
  error?: string;
};

type Deps = {
  /** Request/response to the renderer (board). */
  ask: (type: string, payload: unknown, timeoutMs?: number) => Promise<unknown>;
  /** Fire-and-forget notification to the renderer. */
  tell: (type: string, payload: unknown) => void;
  /** Keep the board drawing although Drift is minimized or covered. */
  keepAwake?: (on: boolean) => void;
};

/** How long a reviewer's browser stays drawn after its last call. */
const DRAWN_MS = 6000;

/** Pages without a background are transparent, which JPEG turns black. */
export function whiteUnder(bgra: Buffer): Buffer {
  for (let i = 0; i < bgra.length; i += 4) {
    const rest = 255 - bgra[i + 3]!;
    if (!rest) continue;
    // Premultiplied colour: white adds exactly the missing coverage.
    for (let c = i; c < i + 3; c++) bgra[c] = Math.min(255, bgra[c]! + rest);
    bgra[i + 3] = 255;
  }
  return bgra;
}

/** Labels that need the user's OK before Claude clicks them. */
const RISKY_LABEL =
  /(결제|구매|주문|송금|이체|삭제|탈퇴|계좌|pay|purchase|buy now|checkout|place order|delete|remove account|transfer|wire)/i;

const SNAPSHOT_JS = `(() => {
  const vw = innerWidth, vh = innerHeight;
  const sel = 'a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[contenteditable=""],[contenteditable=true]';
  document.querySelectorAll('[data-drift-ref]').forEach((e) => e.removeAttribute('data-drift-ref'));
  const out = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue;
    const ref = ++n;
    el.setAttribute('data-drift-ref', String(ref));
    const raw = el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '';
    out.push({
      ref,
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || '',
      role: el.getAttribute('role') || '',
      label: String(raw).trim().replace(/\\s+/g, ' ').slice(0, 80),
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      disabled: !!el.disabled,
    });
    if (n >= 150) break;
  }
  const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 4000);
  return { url: location.href, title: document.title, vw, vh, scrollY: Math.round(scrollY), docH: Math.round(document.documentElement.scrollHeight), elements: out, text };
})()`;

const locateRefJs = (ref: number): string => `((ref) => {
  const el = document.querySelector('[data-drift-ref="' + ref + '"]');
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  const raw = el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('placeholder') || '';
  return {
    x: r.left + r.width / 2,
    y: r.top + r.height / 2,
    label: String(raw).trim().replace(/\\s+/g, ' ').slice(0, 80),
    password: (el.getAttribute('type') || '').toLowerCase() === 'password',
  };
})(${ref})`;

/** Center of the focused element (CSS px), or null. */
const ACTIVE_CENTER_JS = `(() => { const a = document.activeElement; if (!a || a === document.body) return null; const r = a.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return null; return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 }; })()`;

const ACTIVE_IS_PASSWORD_JS = `(() => { const a = document.activeElement; return !!a && (a.getAttribute('type') || '').toLowerCase() === 'password'; })()`;

const scrollJs = (dy: number, to: string): string => `((dy, to) => {
  const pick = () => {
    let el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    while (el && el !== document.body && el !== document.documentElement) {
      const st = getComputedStyle(el);
      if (/(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 4) return el;
      el = el.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  };
  const box = pick();
  if (to === 'top') box.scrollTop = 0;
  else if (to === 'bottom') box.scrollTop = box.scrollHeight;
  else box.scrollBy(0, dy);
  return { scrollTop: Math.round(box.scrollTop), scrollHeight: Math.round(box.scrollHeight), clientHeight: Math.round(box.clientHeight) };
})(${JSON.stringify(dy)}, ${JSON.stringify(to)})`;

/** sendInputEvent key names for common keys. */
const KEY_NAMES: Record<string, string> = {
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  escape: "Escape",
  esc: "Escape",
  backspace: "Backspace",
  delete: "Delete",
  space: "Space",
  arrowup: "Up",
  up: "Up",
  arrowdown: "Down",
  down: "Down",
  arrowleft: "Left",
  left: "Left",
  arrowright: "Right",
  right: "Right",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function waitForLoad(wc: WebContents, timeoutMs: number): Promise<void> {
  if (!wc.isLoading()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      wc.removeListener("did-stop-loading", done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    wc.once("did-stop-loading", done);
  });
}

export function createWebAi(deps: Deps) {
  /** Screenshot px → page DIP, per guest (screenshots may be downscaled). */
  const shotScale = new Map<number, number>();

  const drawn = new Map<string, { timer: NodeJS.Timeout; card?: { cardId: string; wc: WebContents } }>();

  /**
   * Reviewers work while the user is elsewhere: Drift minimized, the card far
   * off screen. Chromium then draws nothing, typing goes nowhere and resizes
   * are ignored, so both are kept drawn (unseen) while the browser is in use.
   */
  async function keepDrawn(claudeCardId: string, now?: { cardId: string; wc: WebContents }): Promise<void> {
    const prev = drawn.get(claudeCardId);
    if (prev) clearTimeout(prev.timer);
    const card = now ?? prev?.card;
    deps.keepAwake?.(true);
    if (card && !card.wc.isDestroyed()) card.wc.setBackgroundThrottling(false);
    drawn.set(claudeCardId, {
      ...(card ? { card } : {}),
      timer: setTimeout(() => {
        drawn.delete(claudeCardId);
        if (card && !card.wc.isDestroyed()) card.wc.setBackgroundThrottling(true);
        if (card) deps.tell("paint", { cardId: card.cardId, on: false });
        if (!drawn.size) deps.keepAwake?.(false);
      }, DRAWN_MS),
    });
    if (card) await deps.ask("paint", { cardId: card.cardId, on: true }, 3000);
  }

  /** Page picture, also for a card scrolled out of the board's view. Null: nothing is drawn. */
  async function capture(cardId: string, wc: WebContents, held: boolean): Promise<NativeImage | null> {
    if (!held) await deps.ask("paint", { cardId, on: true }, 3000);
    try {
      return await Promise.race([
        wc.capturePage().then((img) => (img.isEmpty() ? null : img), () => null),
        sleep(8000).then(() => null),
      ]);
    } finally {
      if (!held) deps.tell("paint", { cardId, on: false });
    }
  }

  async function listCards(): Promise<WebAiCard[]> {
    const r = await deps.ask("list", {});
    return Array.isArray(r) ? (r as WebAiCard[]) : [];
  }

  function describe(c: WebAiCard): string {
    return `- ${c.cardId} "${c.title}" ${c.url} [${c.aiAllowed ? "AI control on" : "AI control off"}]`;
  }

  function pickCard(
    cards: WebAiCard[],
    claudeCardId: string,
    cardArg: unknown
  ): WebAiCard | { error: string } {
    if (!cards.length) {
      return { error: "No web cards on the Drift board. Use web_open to open one." };
    }
    if (typeof cardArg === "string" && cardArg.trim()) {
      const q = cardArg.trim().toLowerCase();
      const hit =
        cards.find((c) => c.cardId.toLowerCase() === q) ||
        cards.find((c) => c.title.toLowerCase().includes(q)) ||
        cards.find((c) => c.url.toLowerCase().includes(q));
      if (hit) return hit;
      return { error: `Web card not found: ${cardArg}\n${cards.map(describe).join("\n")}` };
    }
    const linked = cards.filter((c) => c.sourceCardId === claudeCardId);
    if (linked.length) return linked[linked.length - 1]!;
    const allowed = cards.filter((c) => c.aiAllowed);
    if (allowed.length === 1) return allowed[0]!;
    if (cards.length === 1) return cards[0]!;
    return {
      error: `Several web cards are open; pass "card" (id or title).\n${cards.map(describe).join("\n")}`,
    };
  }

  function guestOf(card: WebAiCard): WebContents | { error: string } {
    if (!card.aiAllowed) {
      return {
        error: `AI control is off for web card "${card.title}". Ask the user to turn on the AI toggle in that card's header, or open your own card with web_open.`,
      };
    }
    const wc =
      card.webContentsId != null ? allWebContents.fromId(card.webContentsId) : undefined;
    if (!wc || wc.isDestroyed()) {
      return { error: `Web card "${card.title}" is not ready yet. Try again in a moment.` };
    }
    return wc;
  }

  async function resolveTarget(
    claudeCardId: string,
    args: Record<string, unknown>
  ): Promise<{ card: WebAiCard; wc: WebContents } | { error: string }> {
    const card = pickCard(await listCards(), claudeCardId, args.card);
    if ("error" in card) return card;
    const wc = guestOf(card);
    if ("error" in wc) return wc;
    return { card, wc };
  }

  /** A reviewer's own web card (it never sees the user's). */
  async function ownCard(cardId: string): Promise<{ card: WebAiCard; wc: WebContents } | { error: string }> {
    const card = (await listCards()).filter((c) => c.sourceCardId === cardId).at(-1);
    if (!card) return { error: "Open a page with web_open first." };
    const wc = guestOf(card);
    return "error" in wc ? wc : { card, wc };
  }

  /** Animate the AI cursor, then send a real click at page DIP coords. */
  async function clickAt(card: WebAiCard, wc: WebContents, x: number, y: number) {
    const px = Math.round(x);
    const py = Math.round(y);
    deps.tell("active", { cardId: card.cardId });
    deps.tell("cursor", { cardId: card.cardId, x: px, y: py, click: true });
    await sleep(380);
    wc.sendInputEvent({ type: "mouseMove", x: px, y: py });
    wc.sendInputEvent({ type: "mouseDown", x: px, y: py, button: "left", clickCount: 1 });
    wc.sendInputEvent({ type: "mouseUp", x: px, y: py, button: "left", clickCount: 1 });
    await sleep(250);
    await waitForLoad(wc, 4000);
  }

  async function pressKey(wc: WebContents, key: string) {
    wc.sendInputEvent({ type: "keyDown", keyCode: key });
    if (key === "Enter") wc.sendInputEvent({ type: "char", keyCode: "\r" });
    if (key === "Space") wc.sendInputEvent({ type: "char", keyCode: " " });
    wc.sendInputEvent({ type: "keyUp", keyCode: key });
  }

  async function confirmRisky(label: string): Promise<boolean> {
    const r = (await deps.ask("confirm", { label }, 120_000)) as { ok?: boolean } | null;
    return r?.ok === true;
  }

  /** Click by snapshot ref; returns the clicked label, or an error. */
  async function clickRef(
    card: WebAiCard,
    wc: WebContents,
    ref: number,
    opts: { forTyping?: boolean } = {}
  ): Promise<{ label: string } | { error: string }> {
    const loc = (await wc.executeJavaScript(locateRefJs(ref), true)) as {
      x: number;
      y: number;
      label: string;
      password: boolean;
    } | null;
    if (!loc) {
      return { error: `Element [${ref}] not found. The page may have changed; call web_snapshot again.` };
    }
    if (opts.forTyping && loc.password) {
      return { error: "That is a password field. Ask the user to type passwords themselves." };
    }
    if (!opts.forTyping && RISKY_LABEL.test(loc.label)) {
      if (!(await confirmRisky(loc.label))) {
        return { error: `The user declined clicking "${loc.label}".` };
      }
    }
    await sleep(120); // let scrollIntoView settle
    const zoom = wc.getZoomFactor();
    await clickAt(card, wc, loc.x * zoom, loc.y * zoom);
    return { label: loc.label };
  }

  async function handleTool(
    claudeCardId: string,
    tool: string,
    rawArgs: unknown,
    /** QA reviewers: own browser profile, and no access to other web cards. */
    opts: { isolated?: boolean } = {}
  ): Promise<WebAiResult> {
    const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
    try {
      if (tool.startsWith("pdf_")) {
        const op = tool.slice(4);
        // Rendering image pages / diffing two versions can take a while.
        const r = (await deps.ask(
          "pdf",
          { op, claudeCardId, args },
          op === "compare" ? 300_000 : 30_000
        )) as { text?: string; image?: { data: string; mimeType: string }; error?: string } | null;
        if (!r) return { error: "The Drift board did not answer." };
        if (r.error) return { error: r.error };
        return { text: r.text || "", ...(r.image ? { image: r.image } : {}) };
      }

      if (tool === "web_list") {
        const cards = await listCards();
        if (!cards.length) return { text: "No web cards on the Drift board." };
        return { text: cards.map(describe).join("\n") };
      }

      if (tool === "web_open") {
        const url = typeof args.url === "string" ? args.url.trim() : "";
        if (!/^https?:\/\//i.test(url)) return { error: "url must start with http:// or https://" };
        // Reviewers keep one card: opening another URL navigates it.
        if (opts.isolated) {
          await keepDrawn(claudeCardId);
          args.card = (await listCards()).filter((c) => c.sourceCardId === claudeCardId).at(-1)?.cardId;
        }
        let targetId: string | undefined;
        if (typeof args.card === "string" && args.card.trim()) {
          const card = pickCard(await listCards(), claudeCardId, args.card);
          if ("error" in card) return card;
          if (!card.aiAllowed) {
            return { error: `AI control is off for "${card.title}". Ask the user to turn on its AI toggle.` };
          }
          targetId = card.cardId;
        }
        const opened = (await deps.ask("open", {
          url,
          sourceCardId: claudeCardId,
          cardId: targetId,
          isolated: opts.isolated === true,
        })) as { cardId?: string; needsPermission?: boolean; error?: string } | null;
        if (!opened?.cardId) return { error: opened?.error || "Could not open the web card." };
        if (opened.needsPermission) {
          return {
            error: `A web card for this URL already exists but AI control is off. Ask the user to turn on its AI toggle, or pass a different URL.`,
          };
        }
        // Wait for the webview to attach, then for the page to load.
        let card: WebAiCard | undefined;
        for (let i = 0; i < 40; i++) {
          card = (await listCards()).find((c) => c.cardId === opened.cardId);
          if (card?.webContentsId != null) break;
          await sleep(200);
        }
        if (!card || card.webContentsId == null) {
          return { text: `Opened web card ${opened.cardId}; the page is still attaching. Call web_snapshot shortly.` };
        }
        const wc = allWebContents.fromId(card.webContentsId);
        if (wc && !wc.isDestroyed()) {
          await sleep(300);
          await waitForLoad(wc, 15_000);
        }
        deps.tell("active", { cardId: card.cardId });
        return {
          text: `Opened web card ${card.cardId} (${wc?.getTitle() || url}). Call web_snapshot to see the page.`,
        };
      }

      const target = opts.isolated
        ? await ownCard(claudeCardId)
        : await resolveTarget(claudeCardId, args);
      if ("error" in target) return target;
      const { card, wc } = target;
      if (opts.isolated) await keepDrawn(claudeCardId, { cardId: card.cardId, wc });

      if (tool === "web_snapshot") {
        deps.tell("active", { cardId: card.cardId });
        deps.tell("scan", { cardId: card.cardId });
        const snap = (await wc.executeJavaScript(SNAPSHOT_JS, true)) as {
          url: string;
          title: string;
          vw: number;
          vh: number;
          scrollY: number;
          docH: number;
          elements: Array<{
            ref: number;
            tag: string;
            type: string;
            role: string;
            label: string;
            x: number;
            y: number;
            disabled: boolean;
          }>;
          text: string;
        };
        const lines = snap.elements.map((e) => {
          const kind = e.role || (e.type ? `${e.tag}[${e.type}]` : e.tag);
          return `[${e.ref}] ${kind} "${e.label}"${e.disabled ? " (disabled)" : ""}`;
        });
        return {
          text: [
            `Card ${card.cardId}: ${snap.title}`,
            `URL: ${snap.url}`,
            `Viewport ${snap.vw}x${snap.vh}, scrolled ${snap.scrollY}/${snap.docH}`,
            "",
            "Interactive elements in view (use ref with web_click / web_type):",
            lines.length ? lines.join("\n") : "(none in view — try web_scroll)",
            "",
            "Visible text (truncated):",
            snap.text,
          ].join("\n"),
        };
      }

      if (tool === "web_screenshot") {
        deps.tell("active", { cardId: card.cardId });
        deps.tell("scan", { cardId: card.cardId });
        const dip = (await wc.executeJavaScript(
          "({ w: innerWidth, h: innerHeight })",
          true
        )) as { w: number; h: number };
        const zoom = wc.getZoomFactor();
        const dipW = Math.max(1, Math.round(dip.w * zoom));
        const targetW = Math.min(dipW, 1280);
        const img = await capture(card.cardId, wc, opts.isolated === true);
        if (!img) return { error: "The page is not being drawn right now (Drift is minimized or the card is collapsed), so there is no picture. Use web_snapshot, or ask the user to bring Drift up." };
        const small = img.resize({ width: targetW });
        const px = small.getSize();
        const raw = small.toBitmap();
        // A display scale factor can leave more pixels than getSize says.
        const scaled = raw.length === px.width * px.height * 4 ? nativeImage.createFromBitmap(whiteUnder(raw), px) : small;
        shotScale.set(wc.id, dipW / targetW);
        const size = scaled.getSize();
        return {
          text: `Screenshot of card ${card.cardId} (${size.width}x${size.height}). For web_click x/y, use pixel coordinates in this image.`,
          image: { data: scaled.toJPEG(72).toString("base64"), mimeType: "image/jpeg" },
        };
      }

      if (tool === "web_click") {
        if (typeof args.ref === "number" || typeof args.ref === "string") {
          const ref = Number(args.ref);
          if (!Number.isFinite(ref)) return { error: "ref must be a number from web_snapshot" };
          const r = await clickRef(card, wc, ref);
          if ("error" in r) return r;
          return { text: `Clicked [${ref}] "${r.label}". Call web_snapshot to see the result.` };
        }
        if (typeof args.x === "number" && typeof args.y === "number") {
          const scale = shotScale.get(wc.id) ?? 1;
          await clickAt(card, wc, args.x * scale, args.y * scale);
          return { text: `Clicked at (${args.x}, ${args.y}). Call web_snapshot or web_screenshot to see the result.` };
        }
        return { error: "Pass ref (from web_snapshot) or x and y (from web_screenshot)." };
      }

      if (tool === "web_type") {
        const textArg = typeof args.text === "string" ? args.text : "";
        // An empty text with clear just empties the field.
        if (!textArg && args.clear !== true) return { error: "text is required" };
        if (args.ref !== undefined) {
          const r = await clickRef(card, wc, Number(args.ref), { forTyping: true });
          if ("error" in r) return r;
        } else if (await wc.executeJavaScript(ACTIVE_IS_PASSWORD_JS, true)) {
          return { error: "The focused field is a password field. Ask the user to type passwords themselves." };
        }
        deps.tell("active", { cardId: card.cardId });
        if (args.ref !== undefined) {
          // Cursor is already on the field (clickRef); just show the badge.
          deps.tell("cursor", { cardId: card.cardId, badge: { kind: "typing" } });
        } else {
          const at = (await wc.executeJavaScript(ACTIVE_CENTER_JS, true)) as { x: number; y: number } | null;
          const zoom = wc.getZoomFactor();
          deps.tell("cursor", {
            cardId: card.cardId,
            ...(at ? { x: Math.round(at.x * zoom), y: Math.round(at.y * zoom) } : {}),
            badge: { kind: "typing" },
          });
          if (at) await sleep(300);
        }
        if (args.clear === true) {
          const selectAll = process.platform === "darwin" ? "meta" : "control";
          wc.sendInputEvent({ type: "keyDown", keyCode: "A", modifiers: [selectAll] });
          wc.sendInputEvent({ type: "keyUp", keyCode: "A", modifiers: [selectAll] });
          await pressKey(wc, "Backspace");
        }
        if (textArg) await wc.insertText(textArg);
        if (args.submit === true) {
          await sleep(80);
          deps.tell("cursor", { cardId: card.cardId, badge: { kind: "key", key: "Enter" } });
          await pressKey(wc, "Enter");
          await sleep(250);
          await waitForLoad(wc, 6000);
        }
        return { text: `Typed ${textArg.length} characters${args.submit === true ? " and pressed Enter" : ""}.` };
      }

      if (tool === "web_key") {
        const name = typeof args.key === "string" ? KEY_NAMES[args.key.toLowerCase()] : undefined;
        if (!name) return { error: `Unsupported key. Use one of: ${Object.keys(KEY_NAMES).join(", ")}` };
        deps.tell("active", { cardId: card.cardId });
        deps.tell("cursor", { cardId: card.cardId, badge: { kind: "key", key: name } });
        await sleep(200);
        await pressKey(wc, name);
        await sleep(150);
        await waitForLoad(wc, 4000);
        return { text: `Pressed ${name}.` };
      }

      if (tool === "web_scroll") {
        const to = args.to === "top" || args.to === "bottom" ? args.to : "";
        const dy = typeof args.dy === "number" ? args.dy : 600;
        deps.tell("active", { cardId: card.cardId });
        const view = (await wc.executeJavaScript("({ w: innerWidth, h: innerHeight })", true)) as { w: number; h: number };
        const zoomS = wc.getZoomFactor();
        const up = to === "top" || (!to && dy < 0);
        deps.tell("cursor", {
          cardId: card.cardId,
          x: Math.round((view.w / 2) * zoomS),
          y: Math.round((view.h / 2) * zoomS),
          badge: { kind: "scroll", dir: up ? "up" : "down" },
        });
        await sleep(350);
        const r = (await wc.executeJavaScript(scrollJs(dy, to), true)) as {
          scrollTop: number;
          scrollHeight: number;
          clientHeight: number;
        };
        await sleep(200);
        return { text: `Scrolled to ${r.scrollTop}/${Math.max(0, r.scrollHeight - r.clientHeight)}. Call web_snapshot to see what is in view.` };
      }

      if (tool === "web_viewport") {
        const width = Math.min(1920, Math.max(280, Math.round(Number(args.width)) || 0));
        const height = Math.min(1400, Math.max(320, Math.round(Number(args.height)) || 720));
        if (!Number(args.width)) return { error: "width is required" };
        await deps.ask("resize", { cardId: card.cardId, width, height });
        await sleep(350);
        const now = (await wc.executeJavaScript("({ w: innerWidth, h: innerHeight })", true)) as { w: number; h: number };
        return { text: `Viewport is now ${now.w}x${now.h}.` };
      }

      return { error: `Unknown web tool: ${tool}` };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  return { handleTool };
}
