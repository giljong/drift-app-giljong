/**
 * The link between this computer and the user's phones. No service in between: the phone connects
 * straight to this computer, over the own network or a VPN.
 *
 * - TLS with a certificate of this computer; the phone pins it from the QR code.
 * - A phone gets in only after the user says yes on this computer, and then has a token of its own.
 * - It can send the commands in COMMANDS and nothing else, each with an id that runs only once.
 */
import { createHash, createPrivateKey, randomBytes, randomUUID, timingSafeEqual, X509Certificate } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import {
  COMMANDS, isOwnNetwork, LEVELS, LINK_PORT, LINK_PROTOCOL, mayDo, pairingLink,
  type Alert, type Command, type Level, type MobileLog, type MobileView,
} from "../../src/shared/mobile";
import { cleanStamp, KEEP_MS, type RequestStamp } from "../../src/shared/request-ledger";
import type { SecretStore } from "../secret-store";
import { fingerprint, makeCertificate } from "./cert";
import { createPreview } from "./preview";

const PAIR_MS = 5 * 60_000;
const ASK_MS = 90_000;
const PING_MS = 15_000;
/** So many pings without a word from the phone: it is away, though nobody closed the connection. */
const MISSED = 2.5;
const MAX_BODY = 256 * 1024;
export const MAX_UPLOAD = 100 * 1024 * 1024;
const UPLOAD_KEEP_MS = 24 * 3_600_000;
/** As long as a phone may still send a command again. Never forgotten by number: another phone's many commands must not push out this one's. */
const REMEMBER_MS = KEEP_MS;
/** A page can be used, not only looked at: what is done there is done for real. */
const PREVIEW_AS: Command = "instruct";

type Device = { id: string; name: string; level: Level; hash: string; pairedAt: number; lastSeen: number };
type Saved = { /** Of this link; no secret. */ id: string; on: boolean; port: number; address?: string; background: boolean; awake: boolean; devices: Device[]; folders: string[]; log: MobileLog[]; alerts: Alert[]; alertN: number; done: Record<string, { at: number; result: unknown }> };
export type Reply = Record<string, unknown> | { error: string };
/** Which request of the user's this is, the same for every try. */
export type PhoneRequest = { requestId: string; stamp?: RequestStamp };
export type Upload = { name: string; path: string };

export type LinkDeps = {
  dir: () => string;
  /** `trouble`: a reason not to use the key that is there. */
  secrets: Pick<SecretStore, "ready" | "has" | "get" | "set"> & { trouble?: () => MobileView["problem"] };
  hostName: string;
  appVersion: string;
  addresses: () => string[];
  /** Listens on this address and no other; "" = there is none, so it does not listen. Without it: on all of them. */
  only?: (chosen: string) => string;
  changed: () => void;
  /** Reads: name → answer. */
  read: Record<string, (q: URLSearchParams) => Promise<Reply> | Reply>;
  /** A file of a task, or null. */
  file: (q: URLSearchParams) => string | null;
  /** What a new connection starts with; later only the differences are sent. */
  snapshot: () => Snapshot;
  run: (cmd: Command, args: Record<string, unknown>, from: { device: string; level?: Level; uploads: (ids: unknown) => Upload[] | null; request?: PhoneRequest }) => Promise<Reply>;
  /** What a phone writes down with a request (src/shared/request-ledger.ts). */
  ledger?: () => { ledger: string; now: number };
  /** An answer with its reason in words, and only with reasons that may be told. */
  said?: (r: Reply) => Reply;
  /** The web page the user connected to a task. */
  preview: (task: string) => string | undefined;
  now?: () => number;
  pingMs?: number;
};
export type Snapshot = { rows: Array<{ id: string }>; rest: Record<string, unknown> };

const sha = (s: string): Buffer => createHash("sha256").update(s).digest();
const clean = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "");

const codeName = (err: unknown): string => String((err as NodeJS.ErrnoException)?.code ?? (err instanceof Error ? err.name : typeof err));

/** An answer as it may be sent and kept: without what is still under way, and only with an error that is a code. Earlier versions kept whole messages. */
export function plainReply(r: Reply): Reply {
  const { later: _later, ...rest } = r as Reply & { later?: unknown };
  if (!("error" in rest) || /^(\w+|(place|env|dirty):\w+|(env:)?windows_value\|\w+)$/.test(String(rest.error))) return rest as Reply;
  return { error: "failed" };
}

/** A manual retry may have a fresh command envelope and fresh upload handles. */
export function instructionRequestId(device: string, commandId: string, requestId: unknown): string | undefined {
  const logical = requestId ?? commandId;
  return typeof logical === "string" && /^[\w-]{16,64}$/.test(logical) ? `${device}:${logical}` : undefined;
}

const fits = (key: string, cert: string): boolean => { try { return new X509Certificate(cert).checkPrivateKey(createPrivateKey(key)); } catch { return false; } };

export function createLink(deps: LinkDeps) {
  const now = deps.now ?? Date.now;
  const pingMs = deps.pingMs ?? PING_MS;
  const file = (): string => path.join(deps.dir(), "link.json");
  const uploadDir = (): string => path.join(deps.dir(), "uploads");
  const saved: Saved = { id: randomUUID(), on: false, port: 0, background: true, awake: false, devices: [], folders: [], log: [], alerts: [], alertN: 0, done: {} };
  try {
    Object.assign(saved, JSON.parse(readFileSync(file(), "utf8")));
  } catch { /* first use */ }
  // Of earlier versions: answers that were never finished, and errors with whole messages in them.
  let old = false;
  const codeOf = (r: Reply): Reply => { const { say: _say, ...code } = plainReply(deps.said?.(r) ?? r) as Reply & { say?: unknown }; return code as Reply; };
  for (const d of Object.values(saved.done)) {
    const r = d.result as (Reply & { pending?: unknown; say?: unknown }) | null;
    if (!r) continue;
    const { say: _say, ...rest } = r;
    const next = "pending" in r ? null : "error" in r ? codeOf(rest as Reply) : r;
    if (JSON.stringify(next) === JSON.stringify(r)) continue;
    d.result = next;
    old = true;
  }

  let server: Server | null = null;
  let problem: MobileView["problem"] = "";
  let pin = "";
  /** Goes up with each new key: what was begun with the one before is given up. */
  let keyNumber = 0;
  /** Where it listens. */
  let at = "";
  let looking: NodeJS.Timeout | null = null;
  let pairing: { code: string; until: number; tries: number } | null = null;
  let ask: { id: string; name: string; check: string; answer: (level: Level | null) => void } | null = null;
  const streams = new Set<{ device: string; res: ServerResponse; rows: Map<string, string>; rest: Map<string, string>; /** When it last answered; missing: an app that does not say. */ heard?: number }>();
  const running = new Map<string, Promise<Reply>>();
  const strikes = new Map<string, { n: number; until: number }>();
  let pushTimer: NodeJS.Timeout | null = null;
  let saveTimer: NodeJS.Timeout | null = null;
  let ping: NodeJS.Timeout | null = null;

  function save(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    mkdirSync(deps.dir(), { recursive: true });
    const text = JSON.stringify(saved);
    const tmp = `${file()}.tmp`;
    try {
      writeFileSync(tmp, text, { mode: 0o600 });
      renameSync(tmp, file());
    } catch {
      // Windows refuses while a virus scanner has the file open.
      writeFileSync(file(), text, { mode: 0o600 });
    }
  }
  /** What cannot be written now is written with the next change. */
  const trySave = (): void => { try { save(); } catch (err) { console.warn("[mobile] could not be saved", codeName(err)); } };
  if (old) trySave();
  const saveSoon = (): void => { saveTimer ??= setTimeout(trySave, 2000); };

  const preview = createPreview({
    url: deps.preview,
    allowed: (id) => { const d = saved.devices.find((x) => x.id === id); return Boolean(d && mayDo(d.level, PREVIEW_AS)); },
    now,
    address: () => at,
  });

  // ── state for the settings page ───────────────────────────────────────

  const isOnline = (id: string): boolean => [...streams].some((s) => s.device === id && (s.heard === undefined || now() - s.heard < pingMs * MISSED));
  const onlineNow = (): string => saved.devices.filter((d) => isOnline(d.id)).map((d) => d.id).join();
  let toldOnline = "";
  const view = (): MobileView => ({
    on: saved.on, running: Boolean(server?.listening), problem, port: saved.port, addresses: deps.addresses(), background: saved.background, awake: saved.awake, folders: saved.folders,
    devices: saved.devices.map(({ hash: _hash, ...d }) => ({ ...d, online: isOnline(d.id) })),
    pairing: pairing && pairing.until > now()
      ? { until: pairing.until, link: pairingLink({ addresses: deps.addresses().map((a) => `${a}:${saved.port}`), pin, code: pairing.code, name: deps.hostName, id: saved.id }) }
      : null,
    ask: ask ? { id: ask.id, name: ask.name, check: ask.check } : null,
    log: saved.log.slice(-60).reverse(),
  });

  function note(device: string, what: string, task: string, ok: boolean): void {
    saved.log.push({ at: now(), device, what, task, ok });
    saved.log.splice(0, Math.max(0, saved.log.length - 300));
    saveSoon();
    deps.changed();
  }

  // ── requests ──────────────────────────────────────────────────────────

  function send(res: ServerResponse, status: number, body: unknown): void {
    if (res.headersSent) return void res.end();
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  }

  /** Ten wrong tokens or codes in a minute: that address waits a minute. */
  function strike(address: string): void {
    const s = strikes.get(address);
    if (s && s.until > now()) s.n++;
    else strikes.set(address, { n: 1, until: now() + 60_000 });
  }
  const isOut = (address: string): boolean => { const s = strikes.get(address); return Boolean(s && s.until > now() && s.n >= 10); };

  function deviceOf(req: IncomingMessage): Device | null {
    const m = /^Bearer ([\w-]{1,64})\.([\w-]{20,100})$/.exec(req.headers.authorization ?? "");
    const d = m && saved.devices.find((x) => x.id === m[1]);
    return d && timingSafeEqual(sha(m[2]!), Buffer.from(d.hash, "base64")) ? d : null;
  }

  async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown> | null> {
    const parts: Buffer[] = [];
    let n = 0;
    for await (const c of req) {
      n += (c as Buffer).length;
      if (n > MAX_BODY) return null;
      parts.push(c as Buffer);
    }
    try {
      const v = JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /** The code gets a phone as far as the question on this computer's screen, once. */
  async function pair(req: IncomingMessage, res: ServerResponse, address: string): Promise<void> {
    const b = await bodyOf(req);
    const name = clean(b?.name, 60) || "Phone";
    const nonce = clean(b?.nonce, 100);
    if (b?.v !== LINK_PROTOCOL) return send(res, 400, { error: "version" });
    if (!pairing || pairing.until <= now()) return send(res, 410, { error: "expired" });
    if (nonce.length < 16 || !timingSafeEqual(sha(String(b.code)), sha(pairing.code))) {
      strike(address);
      if (++pairing.tries >= 5) pairing = null;
      deps.changed();
      return send(res, 403, { error: "code" });
    }
    pairing = null;
    // The same four digits on both screens: the phone asking is the one in the user's hand.
    const check = String(sha(`${String(b.code)}:${nonce}`).readUInt32BE(0) % 10_000).padStart(4, "0");
    const level = await new Promise<Level | null>((resolve) => {
      const timer = setTimeout(() => ask?.answer(null), ASK_MS);
      ask = { id: randomUUID(), name, check, answer: (l) => { clearTimeout(timer); ask = null; resolve(l); deps.changed(); } };
      res.on("close", () => ask?.answer(null));
      deps.changed();
    });
    if (!level || res.destroyed) {
      note(name, "refused", "", false);
      return send(res, 403, { error: "refused" });
    }
    const secret = randomBytes(32).toString("base64url");
    const d: Device = { id: randomUUID(), name, level, hash: sha(secret).toString("base64"), pairedAt: now(), lastSeen: now() };
    saved.devices.push(d);
    save();
    note(name, "paired", "", true);
    send(res, 200, { token: `${d.id}.${secret}`, level, name: deps.hostName });
  }

  function events(req: IncomingMessage, res: ServerResponse, d: Device, q: URLSearchParams): void {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
    const s = { device: d.id, res, rows: new Map<string, string>(), rest: new Map<string, string>(), ...(q.has("here") ? { heard: now() } : {}) };
    streams.add(s);
    res.write(`event: hello\ndata: ${JSON.stringify({ v: LINK_PROTOCOL, name: deps.hostName, id: saved.id, app: deps.appVersion, level: d.level, addresses: deps.addresses().map((a) => `${a}:${saved.port}`), alertN: saved.alertN, now: now(), ...deps.ledger?.() })}\n\n`);
    deliver(s, deps.snapshot());
    // -1: the phone has just been added, old news is not news to it.
    const after = Number(q.get("after") ?? -1);
    if (after >= 0) for (const a of saved.alerts) if (a.n > after) res.write(`event: alert\ndata: ${JSON.stringify(a)}\n\n`);
    req.on("close", () => { streams.delete(s); d.lastSeen = now(); saveSoon(); deps.changed(); });
    deps.changed();
  }

  /** Only what is different from what this connection has seen. */
  function deliver(s: { res: ServerResponse; rows: Map<string, string>; rest: Map<string, string> }, snap: Snapshot): void {
    const out: Record<string, unknown> = {};
    const first = s.rest.size === 0;
    const rows = snap.rows.filter((r) => { const j = JSON.stringify(r); if (s.rows.get(r.id) === j) return false; s.rows.set(r.id, j); return true; });
    const ids = new Set(snap.rows.map((r) => r.id));
    const gone = [...s.rows.keys()].filter((id) => !ids.has(id));
    for (const id of gone) s.rows.delete(id);
    if (rows.length || first) out.rows = rows;
    if (gone.length) out.gone = gone;
    for (const [k, v] of Object.entries(snap.rest)) {
      const j = JSON.stringify(v);
      if (s.rest.get(k) !== j) { s.rest.set(k, j); out[k] = v; }
    }
    if (Object.keys(out).length) s.res.write(`event: state\ndata: ${JSON.stringify(out)}\n\n`);
  }

  function push(): void {
    preview.check();
    if (!streams.size || pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      const snap = deps.snapshot();
      for (const s of streams) deliver(s, snap);
    }, 300);
  }

  /** Files from a phone wait here until a command uses them; after a day they go. */
  const uploads = (d: Device) => (ids: unknown): Upload[] | null => {
    if (ids === undefined) return [];
    if (!Array.isArray(ids) || ids.length > 30) return null;
    const out: Upload[] = [];
    for (const id of ids) {
      const dir = path.join(uploadDir(), d.id, String(id));
      if (!/^[\w-]{36}$/.test(String(id)) || !existsSync(dir)) return null;
      const name = readdirSync(dir)[0];
      if (!name) return null;
      out.push({ name, path: path.join(dir, name) });
    }
    return out;
  };

  async function upload(req: IncomingMessage, res: ServerResponse, d: Device, q: URLSearchParams): Promise<void> {
    const name = path.basename(clean(q.get("name"), 160).replace(/[<>:"/\\|?*]/g, "_")).replace(/^\.+/, "").replace(/[. ]+$/, "") || "file";
    const id = randomUUID();
    const dir = path.join(uploadDir(), d.id, id);
    mkdirSync(dir, { recursive: true });
    const target = path.join(dir, name);
    let n = 0;
    try {
      await pipeline(req, async function* (src) {
        for await (const c of src) {
          n += (c as Buffer).length;
          if (n > MAX_UPLOAD) throw new Error("too big");
          yield c;
        }
      }, createWriteStream(target));
    } catch {
      rmSync(dir, { recursive: true, force: true });
      return send(res, 413, { error: "attachment_too_big" });
    }
    send(res, 200, { id, name });
  }

  function clearUploads(): void {
    try {
      for (const d of readdirSync(uploadDir()))
        for (const id of readdirSync(path.join(uploadDir(), d))) {
          const dir = path.join(uploadDir(), d, id);
          if (now() - statSync(dir).mtimeMs > UPLOAD_KEEP_MS) rmSync(dir, { recursive: true, force: true });
        }
    } catch { /* nothing uploaded yet */ }
  }

  /** The phone repeats a command when it got no answer. The id decides: once run, it only gets the answer again. */
  async function command(req: IncomingMessage, res: ServerResponse, d: Device): Promise<void> {
    const b = await bodyOf(req);
    const cmd = b?.cmd as Command;
    const args = (b?.args && typeof b.args === "object" ? b.args : {}) as Record<string, unknown>;
    if (!b || typeof b.id !== "string" || !/^[\w-]{16,64}$/.test(b.id) || !Object.hasOwn(COMMANDS, cmd)) return send(res, 400, { error: "bad_request" });
    if (!mayDo(d.level, cmd)) {
      note(d.name, String(cmd), clean(args.id, 80), false);
      return send(res, 403, { error: "level" });
    }
    const key = `${d.id}:${b.id}`;
    const requestId = instructionRequestId(d.id, b.id, args.requestId);
    if (!requestId) return send(res, 400, { error: "bad_request" });
    if (cmd === "instruct") args.requestId = requestId;
    const stamp = cleanStamp(b.stamp);
    const past = saved.done[key];
    // Started before a restart and never finished: whether it ran is not known, so it is not run again.
    if (past) {
      const r = running.has(key) ? await running.get(key)! : plainReply((past.result ?? { error: "unknown_result" }) as Reply);
      return send(res, 200, deps.said?.(r) ?? r);
    }
    saved.done[key] = { at: now(), result: null };
    try {
      save();
    } catch (err) {
      // It did not run, so the same request may be sent again.
      delete saved.done[key];
      throw err;
    }
    const work = deps.run(cmd, args, { device: d.name, level: d.level, uploads: uploads(d), request: { requestId, ...(stamp ? { stamp } : {}) } }).catch((err: unknown): Reply => {
      // Its words may name folders of this computer.
      console.error("[mobile] command failed", cmd, err instanceof Error ? err.name : typeof err);
      return { error: "failed" };
    });
    const answer = work.then((r) => plainReply(r));
    running.set(key, answer);
    const later = ((await work) as { later?: Promise<Reply> }).later;
    const result = await answer;
    // Still under way: after a restart nobody knows how it went, so nothing is written down as done yet.
    saved.done[key] = { at: now(), result: later ? null : result };
    // Still under way when it was answered: what came of it replaces the answer and is noted then.
    void later?.catch((): Reply => ({ error: "failed" })).then((r) => {
      if (saved.done[key]) saved.done[key] = { at: now(), result: plainReply(r) };
      running.delete(key);
      trySave();
      note(d.name, cmd === "act" ? clean(args.action, 20) : cmd, clean(args.id, 80), !("error" in r));
    });
    if (!later) running.delete(key);
    // Not run, only asked about: with the user's yes the same one may come again.
    if ("error" in result && /^request_/.test(String(result.error))) delete saved.done[key];
    for (const [k, v] of Object.entries(saved.done)) if (!running.has(k) && v.result && now() - v.at > REMEMBER_MS) delete saved.done[k];
    trySave();
    if (!later) note(d.name, cmd === "act" ? clean(args.action, 20) : cmd, clean(args.id ?? ("id" in result ? result.id : ""), 80), !("error" in result));
    send(res, 200, result);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const address = req.socket.remoteAddress ?? "";
    // A page in a browser has no business here, whatever network it comes from.
    if (!isOwnNetwork(address) || req.headers.origin) return void req.socket.destroy();
    if (isOut(address)) return send(res, 429, { error: "too_many_tries" });
    const url = new URL(req.url ?? "/", "https://drift");
    const what = `${req.method} ${url.pathname}`;
    if (what === "POST /pair") return pair(req, res, address);
    const d = deviceOf(req);
    if (!d) {
      strike(address);
      return send(res, 401, { error: "unknown_device" });
    }
    d.lastSeen = now();
    if (what === "GET /here") {
      const was = isOnline(d.id);
      for (const s of streams) if (s.device === d.id && s.heard !== undefined) s.heard = now();
      if (!was) deps.changed();
      return send(res, 200, { ok: true, ...deps.ledger?.() });
    }
    if (what === "GET /events") return events(req, res, d, url.searchParams);
    if (what === "POST /cmd") return command(req, res, d);
    if (what === "POST /upload") return mayDo(d.level, "instruct") ? upload(req, res, d, url.searchParams) : send(res, 403, { error: "level" });
    if (what === "POST /leave") {
      send(res, 200, { ok: true });
      return remove(d.id);
    }
    if (what === "GET /preview") {
      if (!mayDo(d.level, PREVIEW_AS)) return send(res, 403, { error: "level" });
      const task = clean(url.searchParams.get("id"), 80);
      if (url.searchParams.has("still")) return send(res, 200, { open: preview.isOpen(d.id, task) });
      const c = await certificate();
      const r = await preview.open(d.id, task, "problem" in c ? null : c, saved.port + 20);
      note(d.name, "preview", task, !("error" in r));
      return send(res, "error" in r ? 404 : 200, r);
    }
    if (what === "GET /file") {
      const f = deps.file(url.searchParams);
      if (!f || !statSync(f).isFile()) return send(res, 404, { error: "not_found" });
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": statSync(f).size, "cache-control": "no-store" });
      return pipeline(createReadStream(f), res).catch(() => undefined);
    }
    const read = req.method === "GET" && Object.hasOwn(deps.read, url.pathname.slice(1)) ? deps.read[url.pathname.slice(1)] : undefined;
    if (!read) return send(res, 404, { error: "not_found" });
    const r = await read(url.searchParams);
    send(res, "error" in r ? 404 : 200, r);
  }

  // ── on and off ────────────────────────────────────────────────────────

  function drop(deviceId?: string): void {
    for (const s of [...streams]) if (!deviceId || s.device === deviceId) { streams.delete(s); s.res.destroy(); }
  }

  function remove(id: string): void {
    const d = saved.devices.find((x) => x.id === id);
    if (!d) return;
    saved.devices = saved.devices.filter((x) => x.id !== id);
    for (const k of Object.keys(saved.done)) if (k.startsWith(`${id}:`)) delete saved.done[k];
    rmSync(path.join(uploadDir(), id), { recursive: true, force: true });
    save();
    drop(id);
    preview.check();
    note(d.name, "removed", "", true);
  }

  const certFile = (): string => path.join(deps.dir(), "cert.pem");
  type Certificate = { key: string; cert: string } | { problem: MobileView["problem"] };
  let making: Promise<Certificate> | null = null;
  /** One at a time: two that find nothing would each make one, and the key of the first stay beside the certificate of the second. */
  const certificate = (): Promise<Certificate> => (making ??= oneOf().finally(() => { making = null; }));
  async function oneOf(): Promise<Certificate> {
    await deps.secrets.ready();
    const problem = deps.secrets.trouble?.();
    if (problem) return { problem };
    const key = deps.secrets.get("mobile-key");
    const cert = existsSync(certFile()) ? readFileSync(certFile(), "utf8") : "";
    if (key && fits(key, cert)) return { key, cert };
    // There, but the system does not let us read it: a new one would lock out every paired phone.
    if (cert && !key && deps.secrets.has("mobile-key")) return { problem: "secrets" };
    // Phones know this computer by it. They would take one with another key for a stranger, so the user is asked first (`rekey`).
    if (saved.devices.length) return { problem: "key_lost" };
    const made = makeCertificate();
    if (!(await deps.secrets.set("mobile-key", made.key))) return { problem: deps.secrets.trouble?.() || "secrets" };
    mkdirSync(deps.dir(), { recursive: true });
    writeFileSync(`${certFile()}.tmp`, made.cert);
    renameSync(`${certFile()}.tmp`, certFile());
    return made;
  }

  /** The key is gone, or somebody may know it. What phones were given under it ends here: each is added again with a new code and the user's yes. */
  let rekeying: Promise<void> | null = null;
  const rekey = (): Promise<void> => (rekeying ??= newKey().finally(() => { rekeying = null; }));
  async function newKey(): Promise<void> {
    await making?.catch(() => undefined);
    await deps.secrets.ready();
    const no = deps.secrets.trouble?.();
    keyNumber++;
    stop();
    // No new one could be kept: the phones stay on the list until it can.
    if (no && no !== "key_open") { problem = no; return deps.changed(); }
    // The key first. If this is cut off in between, the next start finds phones without a key and asks again.
    if (!(await deps.secrets.set("mobile-key", ""))) { problem = "secrets"; return deps.changed(); }
    rmSync(certFile(), { force: true });
    const { devices, done } = saved;
    Object.assign(saved, { devices: [], done: {} });
    try { save(); } catch (err) { Object.assign(saved, { devices, done }); throw err; }
    rmSync(uploadDir(), { recursive: true, force: true });
    note(deps.hostName, "rekeyed", "", true);
    if (saved.on) await start();
    deps.changed();
  }

  /** An address may come later: the VPN starts after this program does. */
  function noAddress(): void {
    const told = problem === "address";
    problem = "address";
    looking ??= setTimeout(() => { looking = null; if (saved.on) void start(); }, pingMs);
    looking.unref?.();
    if (!told) deps.changed();
  }

  const listen = (s: Server, port: number): Promise<string> =>
    new Promise((resolve) => {
      const bad = (err: NodeJS.ErrnoException): void => resolve(err.code ?? "failed");
      s.once("error", bad);
      s.listen(port, at, () => { s.off("error", bad); resolve(""); });
    });

  async function start(): Promise<void> {
    if (server) return;
    if (deps.only && !deps.only(saved.address ?? "")) return noAddress();
    const number = keyNumber;
    const c = await certificate();
    // Turned off, or started by another call, while the system asked the user for the key.
    if (server || !saved.on || number !== keyNumber) return;
    at = deps.only ? deps.only(saved.address ?? "") : "0.0.0.0";
    if (!at) return noAddress();
    if ("problem" in c) { problem = c.problem; return deps.changed(); }
    pin = fingerprint(c.cert);
    const s = createServer({ ...c, minVersion: "TLSv1.2" }, (req, res) => {
      handle(req, res).catch((err: unknown) => {
        // Its words may name files of this computer.
        console.warn("[mobile] request failed", codeName(err));
        send(res, 500, { error: "failed" });
      });
    });
    s.headersTimeout = 10_000;
    // A phone answers each ping: over the connection it has, not over a new one each time.
    s.keepAliveTimeout = pingMs * 4;
    s.requestTimeout = 10 * 60_000; // a large photo over a slow network
    s.maxConnections = 100;
    server = s;
    // The port stays once it is chosen: paired phones know it.
    const ports = saved.port ? [saved.port] : Array.from({ length: 10 }, (_, i) => LINK_PORT + i);
    let failed = "";
    for (const p of ports) {
      failed = await listen(s, p);
      if (!failed) { saved.port = p; break; }
      if (failed !== "EADDRINUSE" && failed !== "EACCES") break;
    }
    if (server !== s) return void s.close(); // turned off meanwhile
    // It went away just now.
    if (failed === "EADDRNOTAVAIL" && deps.only) { server = null; return noAddress(); }
    problem = !failed ? "" : failed === "EADDRINUSE" || failed === "EACCES" ? "port" : "failed";
    if (failed) server = null;
    else {
      s.on("error", (err) => console.warn("[mobile]", codeName(err)));
      clearUploads();
      let known = deps.addresses().join();
      ping = setInterval(() => {
        for (const x of streams) x.res.write(": \n\n");
        // Out of reach without a goodbye: the settings page says so, the connection stays for when it is back.
        const on = onlineNow();
        if (on !== toldOnline) { toldOnline = on; deps.changed(); }
        if (deps.only && deps.only(saved.address ?? "") !== at) { stop(); return void start(); }
        const now = deps.addresses().join();
        if (now === known) return;
        known = now;
        // Phones come back at once and are told: a private network turned on later works outside too.
        drop();
        deps.changed();
      }, pingMs);
    }
    trySave();
    deps.changed();
  }

  function stop(): void {
    pairing = null;
    ask?.answer(null);
    drop();
    preview.stop();
    if (ping) clearInterval(ping);
    ping = null;
    if (looking) clearTimeout(looking);
    looking = null;
    server?.close();
    server?.closeAllConnections();
    server = null;
    problem = "";
  }

  return {
    view, push, remove, rekey,
    settings: (): Pick<Saved, "on" | "background" | "awake" | "folders" | "address"> => saved,
    start: (): Promise<void> => (saved.on ? start() : Promise.resolve()),
    async set(p: { on?: boolean; background?: boolean; awake?: boolean; folders?: string[]; address?: string }): Promise<void> {
      if (typeof p.background === "boolean") saved.background = p.background;
      if (typeof p.awake === "boolean") saved.awake = p.awake;
      if (p.folders) saved.folders = [...new Set(p.folders)].slice(0, 50);
      if (typeof p.on === "boolean") saved.on = p.on;
      const moved = typeof p.address === "string" && p.address !== (saved.address ?? "");
      if (moved) saved.address = p.address;
      save();
      if (moved && saved.on) { stop(); await start(); }
      if (p.on === true) await start();
      if (p.on === false) stop();
      deps.changed();
    },
    beginPairing(): void {
      if (!server?.listening) return;
      ask?.answer(null);
      pairing = { code: randomBytes(16).toString("base64url"), until: now() + PAIR_MS, tries: 0 };
      deps.changed();
    },
    endPairing(): void { pairing = null; deps.changed(); },
    answer(id: string, level: unknown): void {
      if (ask?.id === id) ask.answer(LEVELS.includes(level as Level) ? (level as Level) : null);
    },
    setLevel(id: string, level: unknown): void {
      const d = saved.devices.find((x) => x.id === id);
      if (!d || !LEVELS.includes(level as Level)) return;
      d.level = level as Level;
      save();
      preview.check();
      drop(id); // it comes back and is told its new level
      deps.changed();
    },
    alert(a: Omit<Alert, "n" | "at">): void {
      if (!saved.on || !saved.devices.length) return;
      const x: Alert = { ...a, n: ++saved.alertN, at: now() };
      saved.alerts.push(x);
      saved.alerts.splice(0, Math.max(0, saved.alerts.length - 100));
      saveSoon();
      for (const s of streams) s.res.write(`event: alert\ndata: ${JSON.stringify(x)}\n\n`);
    },
    dispose(): void {
      if (pushTimer) clearTimeout(pushTimer);
      if (saveTimer) trySave();
      stop();
    },
  };
}
export type Link = ReturnType<typeof createLink>;
