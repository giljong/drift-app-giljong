/** The web page a task works on: which addresses may be shown, and where. */

/** Names below `localhost` belong to this computer too: every task's server has one of its own (task-env.ts). */
const isLoopback = (host: string): boolean => host === "localhost" || host === "127.0.0.1" || host === "[::1]" || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.localhost$/.test(host);

/** What the user typed, as an address: `5173` and `localhost:5173/shop` will do. null: not a web page. */
export function cleanPreview(raw: unknown): string | null {
  const s = typeof raw === "string" ? raw.trim().slice(0, 2000) : "";
  if (!s) return null;
  const full = /^\d{2,5}(\/|$)/.test(s) ? `http://localhost:${s}` : /^https?:\/\//i.test(s) ? s : /^[\w.-]+(:\d+)?(\/|$)/.test(s) || s.startsWith("[::1]") ? `${/^([\w-]+\.)*localhost(?=[:/]|$)|^(127\.0\.0\.1|\[::1\])/i.test(s) ? "http" : "https"}://${s}` : "";
  try {
    const u = new URL(full);
    if (u.username || u.password) return null;
    // A server says 0.0.0.0 when it listens everywhere; it is not an address to go to.
    if (u.hostname === "0.0.0.0") u.hostname = "localhost";
    return u.href;
  } catch {
    return null;
  }
}

/** A page this computer serves itself. Only such a page may be passed on to a phone. */
export function localServer(url: string | undefined): { host: string; port: number; path: string } | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" || !isLoopback(u.hostname)) return null;
    return { host: u.hostname.replace(/^\[|\]$/g, ""), port: Number(u.port || 80), path: `${u.pathname}${u.search}${u.hash}` };
  } catch {
    return null;
  }
}
