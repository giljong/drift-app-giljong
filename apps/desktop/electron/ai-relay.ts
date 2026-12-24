/**
 * Between an AI session and a service the user connected. The session gets a local address and no
 * key: a tool, a log or a transcript of that session cannot show what it never had. On the way
 * through, tokens are counted from the service's own numbers and the user's monthly limit holds.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { checkKey, costUsd, readUsage, type Connection, type ConnectionCheck } from "../src/shared/connections";
import type { TokenCount } from "../src/shared/task-core";

const MAX_BODY = 60 * 1024 * 1024;
const TEST_MS = 60_000;
/** What the two CLIs call. Anything else would be a way to reach the service with the user's key. */
const ROUTES: Record<Connection["api"], RegExp> = {
  anthropic: /^(POST \/v1\/messages(\/count_tokens)?|(GET|HEAD) \/v1\/models(\/[\w.:-]+)?)$/,
  responses: /^(POST \/responses(\/compact)?|GET \/models)$/,
};
const ZERO: TokenCount = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export type MonthUse = TokenCount & { calls: number; usd: number };

type Deps = {
  dir: () => string;
  connections: () => Connection[];
  key: (id: string) => string;
  fetch?: typeof fetch;
  now?: () => number;
};

export function createAiRelay(deps: Deps) {
  const call = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const open = new Map<string, string>();
  const file = (): string => path.join(deps.dir(), "usage.json");
  let used: Record<string, Record<string, MonthUse>> | null = null;
  let saving: NodeJS.Timeout | null = null;

  const month = (): string => new Date(now()).toISOString().slice(0, 7);
  function table(): Record<string, Record<string, MonthUse>> {
    if (!used) {
      try {
        used = existsSync(file()) ? (JSON.parse(readFileSync(file(), "utf8")) as NonNullable<typeof used>) : {};
      } catch {
        used = {};
      }
    }
    return used;
  }
  const useOf = (id: string): MonthUse => table()[id]?.[month()] ?? { ...ZERO, calls: 0, usd: 0 };

  function note(c: Connection, n: TokenCount): void {
    if (!n.input && !n.output && !n.cacheRead && !n.cacheWrite) return;
    const u = { ...useOf(c.id) };
    u.calls++;
    for (const k of ["input", "output", "cacheRead", "cacheWrite"] as const) u[k] += n[k];
    if (c.prices) u.usd += costUsd(n, c.prices);
    (table()[c.id] ??= {})[month()] = u;
    saving ??= setTimeout(flush, 1000);
    saving.unref?.();
  }
  function flush(): void {
    if (saving) clearTimeout(saving);
    saving = null;
    if (!used) return;
    mkdirSync(deps.dir(), { recursive: true });
    writeFileSync(`${file()}.tmp`, JSON.stringify(used), "utf8");
    renameSync(`${file()}.tmp`, file());
  }

  const overLimit = (c: Connection): boolean => Boolean(c.monthlyUsd && c.prices && useOf(c.id).usd >= c.monthlyUsd);

  function headers(c: Connection, from: IncomingMessage["headers"] = {}): Record<string, string> {
    const out: Record<string, string> = { "content-type": "application/json", accept: String(from.accept ?? "*/*") };
    for (const h of ["anthropic-version", "anthropic-beta", "user-agent"]) if (typeof from[h] === "string") out[h] = from[h] as string;
    if (c.api === "anthropic") out["anthropic-version"] ??= "2023-06-01";
    const key = c.auth === "none" ? "" : deps.key(c.id);
    if (key) out[c.auth === "x-api-key" ? "x-api-key" : "authorization"] = c.auth === "x-api-key" ? key : `Bearer ${key}`;
    return out;
  }
  /** Some services repeat the key in their error text. */
  const hide = (c: Connection, s: string): string => {
    const key = deps.key(c.id);
    return key.length > 6 ? s.split(key).join("***") : s;
  };

  const refuse = (res: ServerResponse, status: number, type: string, message: string): void => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "error", error: { type, message } }));
  };

  /** Handles `/ai/<token>/…`. */
  async function handle(req: IncomingMessage, res: ServerResponse, token: string, rest: string, search: string): Promise<void> {
    const c = deps.connections().find((x) => x.id === open.get(token));
    // A browser page always names its origin; the CLIs never do.
    if (!c || req.headers.origin) return refuse(res, 401, "authentication_error", "This session has no access. Restart it from Drift.");
    if (!ROUTES[c.api].test(`${req.method} ${rest}`)) return refuse(res, 404, "not_found_error", "Not available through Drift.");
    if (overLimit(c)) return refuse(res, 402, "billing_error", `Drift stopped: this month's limit of $${c.monthlyUsd} for ${c.label} is used up. The user can raise it in Drift's settings.`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const b of req) {
      size += (b as Buffer).length;
      if (size > MAX_BODY) return refuse(res, 413, "request_too_large", "The request is too large.");
      chunks.push(b as Buffer);
    }
    const stop = new AbortController();
    res.on("close", () => stop.abort());
    let up: Response;
    try {
      up = await call(`${c.baseUrl}${rest}${search}`, {
        method: req.method,
        headers: headers(c, req.headers),
        ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        // Following one would carry the key to wherever it points.
        redirect: "manual",
        signal: stop.signal,
      });
    } catch (err) {
      if (stop.signal.aborted) return;
      return refuse(res, 502, "api_error", `${c.label} could not be reached: ${hide(c, reason(err))}`);
    }
    if (up.status >= 300 && up.status < 400) return refuse(res, 502, "api_error", `${c.label} redirected the request; check its address.`);
    const type = up.headers.get("content-type") ?? "application/json";
    const pass: Record<string, string> = { "content-type": type };
    for (const h of ["retry-after", "request-id", "x-should-retry"]) if (up.headers.get(h)) pass[h] = up.headers.get(h)!;
    if (!up.ok || !up.body) {
      const text = await up.text().catch(() => "");
      res.writeHead(up.status, pass);
      res.end(hide(c, text));
      return;
    }
    res.writeHead(up.status, pass);
    const stream = type.includes("event-stream");
    let n: TokenCount = { ...ZERO };
    let text = "";
    const decoder = new TextDecoder();
    const take = (line: string): void => {
      if (!line.includes("_tokens")) return;
      try {
        n = readUsage(JSON.parse(line.replace(/^data:\s*/, "")), n);
      } catch {
        /* not a JSON event */
      }
    };
    try {
      for await (const b of up.body as unknown as AsyncIterable<Uint8Array>) {
        if (!res.write(b)) await new Promise<void>((r) => { res.once("drain", r); res.once("close", r); });
        text += decoder.decode(b, { stream: true });
        if (stream) {
          const lines = text.split("\n");
          text = lines.pop()!;
          lines.forEach(take);
        }
      }
      take(text);
    } catch {
      /* the session or the service ended the stream; what arrived still counts */
    }
    note(c, n);
    res.end();
  }

  // ── check ─────────────────────────────────────────────────────────────

  /**
   * Asks the service itself, in small steps: does it answer as a stream, does it call a tool,
   * does it see a picture. Nothing is assumed from its name.
   */
  async function check(c: Connection, key: string): Promise<ConnectionCheck> {
    const out: ConnectionCheck = { at: now(), of: checkKey(c), reply: false, stream: null, tools: null, images: null, ms: 0 };
    const h = { ...headers({ ...c, auth: "none" }), ...(c.auth === "none" || !key ? {} : c.auth === "x-api-key" ? { "x-api-key": key } : { authorization: `Bearer ${key}` }) };
    const secret = (s: string): string => (key.length > 6 ? s.split(key).join("***") : s);
    // `[1m]` is Claude Code's own suffix for a long context; services do not know it.
    const model = c.model.replace(/\[1m\]$/, "");
    const total: TokenCount = { ...ZERO };
    const ask = async (body: Record<string, unknown>): Promise<{ events: Array<Record<string, unknown>>; stream: boolean }> => {
      const r = await call(`${c.baseUrl}${c.api === "anthropic" ? "/v1/messages" : "/responses"}`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ model, stream: true, ...body }),
        redirect: "manual",
        signal: AbortSignal.timeout(TEST_MS),
      });
      const text = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status} ${brief(text)}`);
      const stream = (r.headers.get("content-type") ?? "").includes("event-stream");
      const events = (stream ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)) : [text]).flatMap((l) => {
        try {
          return [JSON.parse(l) as Record<string, unknown>];
        } catch {
          return [];
        }
      });
      const n = events.reduce<TokenCount>((x, e) => readUsage(e, x), ZERO);
      for (const k of ["input", "output", "cacheRead", "cacheWrite"] as const) total[k] += n[k];
      const failed = events.find((e) => e.type === "error" || e.type === "response.failed");
      if (failed) throw new Error(brief(JSON.stringify(failed)));
      return { events, stream };
    };
    const user = (content: unknown): Record<string, unknown> =>
      c.api === "anthropic" ? { max_tokens: 2000, messages: [{ role: "user", content }] } : { max_output_tokens: 2000, store: false, input: [{ role: "user", content }] };
    const said = (events: Array<Record<string, unknown>>): string =>
      events
        .map((e) => {
          const d = (e.delta ?? {}) as Record<string, unknown> | string;
          return typeof d === "string" ? (e.type === "response.output_text.delta" ? d : "") : typeof d.text === "string" ? d.text : "";
        })
        .join("") || JSON.stringify(events);
    try {
      const started = now();
      const first = await ask(user("Reply with the single word READY."));
      out.ms = now() - started;
      out.reply = /ready/i.test(said(first.events));
      out.stream = first.stream;
      if (!out.reply) throw new Error("It answered, but not to what was asked.");
      const props = { type: "object", properties: { city: { type: "string" } }, required: ["city"] };
      const tool = c.api === "anthropic" ? { name: "get_weather", description: "Weather of a city", input_schema: props } : { type: "function", name: "get_weather", description: "Weather of a city", parameters: props };
      out.tools = await ask({ ...user("What is the weather in Seoul? Use the tool."), tools: [tool] })
        .then((r) => /"type":"(tool_use|function_call)"/.test(JSON.stringify(r.events)) && /get_weather/.test(JSON.stringify(r.events)))
        .catch((err: unknown) => {
          out.error = secret(reason(err));
          return false;
        });
      const png = redPng().toString("base64");
      const picture =
        c.api === "anthropic"
          ? [{ type: "image", source: { type: "base64", media_type: "image/png", data: png } }, { type: "text", text: "What color is this picture? One English word." }]
          : [{ type: "input_image", image_url: `data:image/png;base64,${png}` }, { type: "input_text", text: "What color is this picture? One English word." }];
      out.images = await ask(user(picture)).then((r) => /\bred\b/i.test(said(r.events)), () => false);
    } catch (err) {
      out.error ??= secret(reason(err));
    }
    const list = await call(`${c.baseUrl}${c.api === "anthropic" ? "/v1/models" : "/models"}`, { headers: h, redirect: "manual", signal: AbortSignal.timeout(10_000) })
      .then((r) => (r.ok ? (r.json() as Promise<{ data?: Array<{ id?: unknown }> }>) : null))
      .catch(() => null);
    const models = (list?.data ?? []).map((m) => String(m?.id ?? "")).filter(Boolean).slice(0, 300);
    if (models.length) out.models = models;
    note(c, total);
    return out;
  }

  return {
    /** Address for one session. It works until Drift closes. */
    lease(connectionId: string): string {
      const token = randomBytes(24).toString("base64url");
      open.set(token, connectionId);
      return `/ai/${token}`;
    },
    handle,
    check,
    use: (id: string): MonthUse => useOf(id),
    overLimit,
    forget(id: string): void {
      for (const [token, c] of open) if (c === id) open.delete(token);
    },
    flush,
  };
}

export type AiRelay = ReturnType<typeof createAiRelay>;

const reason = (err: unknown): string => {
  const e = err as { message?: string; name?: string; cause?: { code?: string; message?: string } };
  if (e?.name === "TimeoutError") return "No answer within a minute.";
  return String(e?.cause?.code ?? e?.cause?.message ?? e?.message ?? err).slice(0, 300);
};
function brief(text: string): string {
  try {
    const o = JSON.parse(text) as { error?: { message?: string } | string; message?: string; response?: { error?: { message?: string } } };
    const m = typeof o.error === "string" ? o.error : (o.error?.message ?? o.response?.error?.message ?? o.message);
    if (m) return String(m).slice(0, 250);
  } catch {
    /* plain text */
  }
  return text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 250);
}

/** A 48 × 48 red square. */
function redPng(): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer): number => (b.reduce((c, x) => crcTable[(c ^ x) & 255]! ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [len, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    len.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const size = 48;
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => [220, 20, 20]).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}
