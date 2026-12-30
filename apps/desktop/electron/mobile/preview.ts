/**
 * Shows a phone the web page a task works on. The page comes from a development server on this
 * computer that only listens to this computer, so it is passed on, under these rules:
 *
 * - Only the address the user connected to that task, and only when this computer serves it itself.
 *   The phone names a task, never an address.
 * - A paired phone with full access asks over its own connection and gets a ticket that works once
 *   and for a minute. The ticket becomes a cookie that belongs to this phone and this task.
 * - It has a port of its own: a page being developed must not reach the commands of the phone link.
 * - It ends, open connections included, when the phone is removed, its level drops, the address
 *   changes or the link is turned off.
 */
import { randomBytes } from "node:crypto";
import { request, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { isOwnNetwork } from "../../src/shared/mobile";
import { localServer } from "../../src/shared/preview";

const TICKET_MS = 60_000;
const SESSION_MS = 12 * 3_600_000;
const COOKIE = "drift_preview";
const OPEN = "/__drift_open";

type Session = { device: string; task: string; url: string; until: number; sockets: Set<Duplex> };

export type PreviewDeps = {
  /** The address the user connected to the task. */
  url: (task: string) => string | undefined;
  allowed: (device: string) => boolean;
  /** Where the link itself listens: nowhere else either. */
  address?: () => string;
  now?: () => number;
};

const cookiesOf = (h: IncomingHttpHeaders): string[] => (h.cookie ?? "").split(/;\s*/).filter(Boolean);

export function createPreview(deps: PreviewDeps) {
  const now = deps.now ?? Date.now;
  const tickets = new Map<string, { device: string; task: string; until: number }>();
  const sessions = new Map<string, Session>();
  let server: Server | null = null;
  let port = 0;

  const good = (s: Session): boolean => s.until > now() && deps.allowed(s.device) && deps.url(s.task) === s.url;
  function end(id: string): void {
    const s = sessions.get(id);
    sessions.delete(id);
    if (s) for (const x of s.sockets) x.destroy();
  }
  /** Something about phones or tasks has changed. */
  function check(): void {
    for (const [id, s] of [...sessions]) if (!good(s)) end(id);
  }

  function sessionOf(req: IncomingMessage): Session | null {
    const id = cookiesOf(req.headers).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";
    const s = sessions.get(id);
    if (!s) return null;
    if (good(s)) return s;
    end(id);
    return null;
  }

  /** As if the browser were on this computer; the server must not learn or need anything of the phone. */
  function forward(req: IncomingMessage, host: string): OutgoingHttpHeaders {
    const here = `https://${req.headers.host ?? ""}`;
    const swap = (v: string | undefined): string | undefined => (v?.startsWith(here) ? `http://${host}${v.slice(here.length)}` : v);
    const cookie = cookiesOf(req.headers).filter((c) => !c.startsWith(`${COOKIE}=`)).join("; ");
    const h: OutgoingHttpHeaders = { ...req.headers, host };
    delete h.cookie;
    if (cookie) h.cookie = cookie;
    for (const k of ["origin", "referer"] as const) if (req.headers[k]) h[k] = swap(req.headers[k]);
    return h;
  }

  /** Addresses of the server become addresses the phone can follow. */
  function back(h: IncomingHttpHeaders, host: string): OutgoingHttpHeaders {
    const out: OutgoingHttpHeaders = { ...h };
    delete out["strict-transport-security"];
    // Going back, a browser shows such files without asking again: that would be the code from before a change.
    if (/no-cache/i.test(h["cache-control"] ?? "")) out["cache-control"] = "no-store";
    if (h.location) out.location = h.location.replace(new RegExp(`^http://${host.replace(/[.[\]]/g, "\\$&")}(?=/|$)`), "") || "/";
    if (h["set-cookie"]) out["set-cookie"] = h["set-cookie"].filter((c) => !c.trimStart().startsWith(COOKIE)).map((c) => c.replace(/;\s*domain=[^;]*/gi, ""));
    return out;
  }

  /** A task has a name of its own below `localhost`; not every system finds this computer by it. */
  const reach = (host: string): string => (host.endsWith(".localhost") ? "localhost" : host);
  const hostOf = (t: { host: string; port: number }): string => `${t.host.includes(":") ? `[${t.host}]` : t.host}:${t.port}`;
  function say(res: ServerResponse, status: number, code: string): void {
    if (res.headersSent) return void res.destroy();
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-drift-preview": code });
    res.end(code);
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    if (!isOwnNetwork(req.socket.remoteAddress ?? "")) return void req.socket.destroy();
    const at = new URL(req.url ?? "/", "https://drift");
    if (at.pathname === OPEN) {
      const key = at.searchParams.get("t") ?? "";
      const k = tickets.get(key);
      tickets.delete(key);
      const url = k && k.until > now() && deps.allowed(k.device) ? deps.url(k.task) : undefined;
      const to = localServer(url);
      if (!k || !url || !to) return say(res, 403, "expired");
      // One page at a time for each phone.
      for (const [id, s] of [...sessions]) if (s.device === k.device) end(id);
      const id = randomBytes(32).toString("base64url");
      sessions.set(id, { device: k.device, task: k.task, url, until: now() + SESSION_MS, sockets: new Set() });
      res.writeHead(302, { location: to.path, "cache-control": "no-store", "referrer-policy": "no-referrer", "set-cookie": `${COOKIE}=${id}; Path=/; HttpOnly; Secure; SameSite=Lax` });
      return void res.end();
    }
    const s = sessionOf(req);
    const to = s && localServer(s.url);
    if (!s || !to) return say(res, 403, "expired");
    s.sockets.add(req.socket);
    req.socket.once("close", () => s.sockets.delete(req.socket));
    const out = request({ host: reach(to.host), port: to.port, method: req.method, path: req.url, headers: forward(req, hostOf(to)) }, (r) => {
      res.writeHead(r.statusCode ?? 502, back(r.headers, hostOf(to)));
      r.pipe(res);
      r.on("error", () => res.destroy());
    });
    out.on("error", () => say(res, 502, "not_running"));
    res.on("close", () => out.destroy());
    req.pipe(out);
  }

  /** WebSockets: this is how a development server tells the page that the code has changed. */
  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => socket.destroy());
    const s = isOwnNetwork(req.socket.remoteAddress ?? "") ? sessionOf(req) : null;
    const to = s && localServer(s.url);
    if (!s || !to) return void socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
    const out = connect({ host: reach(to.host), port: to.port, autoSelectFamily: true }, () => {
      const lines = Object.entries(forward(req, hostOf(to))).flatMap(([k, v]) => (v === undefined ? [] : [v].flat().map((x) => `${k}: ${String(x)}`)));
      out.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) out.write(head);
      out.pipe(socket);
      socket.pipe(out);
    });
    for (const x of [socket, out]) {
      s.sockets.add(x);
      x.on("close", () => { s.sockets.delete(x); socket.destroy(); out.destroy(); });
    }
    out.on("error", () => out.destroy());
  }

  const listen = (s: Server, p: number): Promise<boolean> =>
    new Promise((resolve) => {
      const bad = (): void => resolve(false);
      s.once("error", bad);
      s.listen(p, deps.address?.() || "0.0.0.0", () => { s.off("error", bad); resolve(true); });
    });

  /** Listens from the first time a phone wants to see a page. */
  let starting: Promise<boolean> | null = null;
  async function start(cert: { key: string; cert: string }, near: number): Promise<boolean> {
    if (server?.listening) return true;
    const s = createServer({ ...cert, minVersion: "TLSv1.2" }, handle);
    s.on("upgrade", upgrade);
    s.headersTimeout = 10_000;
    s.maxConnections = 200;
    server = s;
    // The same port again, so that what the page stored on the phone is found again.
    const ok = (await listen(s, near)) || (await listen(s, 0));
    if (server !== s) { s.close(); return false; }
    if (!ok) { server = null; return false; }
    s.on("error", (err) => console.warn("[preview]", err));
    port = (s.address() as { port: number }).port;
    return true;
  }

  return {
    async open(device: string, task: string, cert: { key: string; cert: string } | null, near: number): Promise<{ port: number; path: string } | { error: string }> {
      if (!localServer(deps.url(task))) return { error: "no_preview" };
      starting ??= (cert ? start(cert, near) : Promise.resolve(false)).finally(() => { starting = null; });
      if (!(await starting)) return { error: "failed" };
      for (const [k, x] of tickets) if (x.until <= now()) tickets.delete(k);
      const t = randomBytes(32).toString("base64url");
      tickets.set(t, { device, task, until: now() + TICKET_MS });
      return { port, path: `${OPEN}?t=${t}` };
    },
    /** Whether what the phone has open still works, for when it comes back after a break. */
    isOpen: (device: string, task: string): boolean => [...sessions.values()].some((s) => s.device === device && s.task === task && good(s)),
    check,
    stop(): void {
      tickets.clear();
      for (const id of [...sessions.keys()]) end(id);
      server?.close();
      server?.closeAllConnections();
      server = null;
    },
  };
}
