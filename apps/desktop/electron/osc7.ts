/** OSC 7: what a shell writes at every prompt to say in which folder it is. */
export function normalizeFsPath(p: string): string {
  try {
    // macOS often reports Hangul as NFD; NFC matches what users expect in the UI.
    return p.normalize("NFC");
  } catch {
    return p;
  }
}

export function osc7ToPath(uri: string): string | null {
  const raw = uri.trim();
  if (!raw) return null;
  try {
    if (raw.startsWith("file://")) {
      const u = new URL(raw);
      const decoded = decodeURIComponent(u.pathname || "");
      return decoded ? normalizeFsPath(decoded) : null;
    }
  } catch {
    /* fall through */
  }
  const withoutScheme = raw.replace(/^file:\/\//, "");
  const idx = withoutScheme.indexOf("/");
  if (idx >= 0) return normalizeFsPath(withoutScheme.slice(idx));
  return withoutScheme.startsWith("/") ? normalizeFsPath(withoutScheme) : null;
}

/** The last folder named in the output (`\x1b]7;file://host/path\x07`, or ST-terminated), and what has to wait for the next chunk. */
export function scanOsc7(before: string, chunk: string): { rest: string; path: string | null } {
  const merged = before + chunk;
  let rest = merged.length > 4000 ? merged.slice(-2000) : merged;
  let path: string | null = null;
  for (const m of rest.matchAll(/\x1b\]7;([^\x07\x1b]*)(?:\x07|\x1b\\)/g)) path = osc7ToPath(m[1] ?? "") ?? path;
  // Drop consumed complete sequences; keep a short tail for split packets.
  const last = Math.max(rest.lastIndexOf("\x07"), rest.lastIndexOf("\x1b\\"));
  if (last >= 0) rest = rest.slice(last + 1);
  return { rest, path };
}
