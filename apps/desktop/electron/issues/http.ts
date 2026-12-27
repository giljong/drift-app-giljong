import type { IssueErrorCode } from "../../src/shared/issues";

export class IssueError extends Error {
  constructor(readonly code: IssueErrorCode, message = "", /** Epoch ms from when it may work again. */ readonly until?: number) {
    super(message || code);
  }
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type HttpDeps = { fetch: Fetch; now?: () => number };
export type Answer<T> = { data: T; headers: Headers };
type Ask = { query?: Record<string, string | number | boolean | undefined>; body?: unknown; ms?: number; headers?: Record<string, string> };
export type Http = ReturnType<typeof createHttp>;

const HOUR = 3_600_000;
/** Longest wait a service may ask for; a wrong clock over there must not silence a connection for days. */
const MAX_REST = HOUR;
export const MAX_JSON = 20 * 1024 * 1024;

const TLS = /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/i;
const NET = /ENOTFOUND|EAI_AGAIN|ECONN|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ETIMEDOUT|ERR_INTERNET|ERR_NAME|ERR_ADDRESS|ERR_NETWORK|ERR_CONNECTION|ERR_EMPTY_RESPONSE|ERR_PROXY|ERR_TUNNEL|ERR_TIMED|TimeoutError|aborted due to timeout|fetch failed/i;

/** The service's words for what is wrong, without the page of HTML a proxy may answer with. */
export function reasonOf(raw: string): string {
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const list = [o.errorMessages, o.errors, o.message, o.error_description, o.error].flatMap((x): unknown[] => (Array.isArray(x) ? x : x && typeof x === "object" ? Object.values(x) : [x]));
    return list.map((x) => (typeof x === "string" ? x : ((x as { message?: unknown } | null)?.message ?? ""))).filter((x) => typeof x === "string" && x).join(" ").slice(0, 300);
  } catch {
    return "";
  }
}

/** When a service that asked for a rest may be asked again. */
export function restFrom(h: Headers, now: number): number {
  const after = h.get("retry-after");
  const s = Number(after);
  let at: number;
  if (after && Number.isFinite(s)) at = now + Math.max(1, s) * 1000;
  else if (after && Date.parse(after)) at = Date.parse(after);
  else {
    const reset = Number(h.get("x-ratelimit-reset") ?? h.get("ratelimit-reset"));
    at = reset > 1e9 ? reset * 1000 : now + 60_000;
  }
  return Math.min(at, now + MAX_REST);
}
/** One request, with what can go wrong on the way told apart. */
export async function sendOut(fetch: Fetch, url: string, init: RequestInit, ms: number): Promise<Response> {
  try {
    // A redirect could carry the token to another server.
    return await fetch(url, { redirect: "error", credentials: "omit", cache: "no-store", ...init, signal: AbortSignal.timeout(ms) });
  } catch (err) {
    const e = err as { name?: string; message?: string; cause?: { code?: string } };
    const words = `${e.cause?.code ?? ""} ${e.name ?? ""} ${e.message ?? ""}`;
    throw new IssueError(TLS.test(words) ? "tls" : NET.test(words) ? "network" : "server", (e.cause?.code ?? e.message ?? "").slice(0, 200));
  }
}
/** What a refusal means, whichever service it comes from. */
export function refusal(r: Response, raw: string, now: number): IssueError {
  const why = reasonOf(raw);
  const spent = r.status === 403 && (r.headers.get("x-ratelimit-remaining") === "0" || r.headers.has("retry-after") || /rate limit/i.test(why));
  if (r.status === 429 || spent) return new IssueError("limit", why, restFrom(r.headers, now));
  const code: IssueErrorCode = r.status === 401 ? "auth" : r.status === 402 ? "paid" : r.status === 403 ? "denied" : r.status === 404 || r.status === 410 ? "gone" : r.status === 413 ? "too_large" : r.status >= 500 || r.status === 408 ? "server" : "bad_request";
  return new IssueError(code, why || `HTTP ${r.status}`);
}

/**
 * The calls of one connection: one after the other, only to the address it was set up for, with a rest when the
 * service asks for one. Certificates are checked by the system's rules and there is no way around that here.
 */
export function createHttp(base: string, headers: () => Promise<Record<string, string>> | Record<string, string>, deps: HttpDeps) {
  const now = deps.now ?? Date.now;
  let last: Promise<unknown> = Promise.resolve();
  let rest = 0;
  const calls: number[] = [];
  /** Answers with a mark: asked again, an unchanged one costs nothing of the hourly limit. */
  const kept = new Map<string, { etag: string; answer: Answer<unknown> }>();

  function count(): number {
    while (calls.length && calls[0]! < now() - HOUR) calls.shift();
    return calls.length;
  }
  async function once(method: string, at: string, o: Ask): Promise<Answer<unknown>> {
    if (rest > now()) throw new IssueError("limit", "", rest);
    const url = new URL(`${base}${at}`);
    if (url.origin !== new URL(base).origin) throw new IssueError("bad_address");
    for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    const old = method === "GET" ? kept.get(url.href) : undefined;
    calls.push(now());
    count();
    const r = await sendOut(deps.fetch, url.href, {
      method,
      headers: { accept: "application/json", ...(await headers()), ...o.headers, ...(old ? { "if-none-match": old.etag } : {}), ...(o.body === undefined ? {} : { "content-type": "application/json" }) },
      ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
    }, o.ms ?? 20_000);
    if (r.status === 304 && old) return old.answer;
    const raw = await r.text();
    if (raw.length > MAX_JSON) throw new IssueError("too_large");
    if (!r.ok) throw refused(r, raw);
    if (Number(r.headers.get("x-ratelimit-remaining") ?? r.headers.get("ratelimit-remaining") ?? 1) === 0) rest = restFrom(r.headers, now());
    let data: unknown = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      // A sign-in page of a proxy, or another program at this address.
      throw new IssueError("bad_address");
    }
    const answer = { data, headers: r.headers };
    const etag = r.headers.get("etag");
    if (method === "GET" && etag) {
      kept.delete(url.href);
      kept.set(url.href, { etag, answer });
      if (kept.size > 60) kept.delete(kept.keys().next().value!);
    }
    return answer;
  }

  function refused(r: Response, raw: string): IssueError {
    const e = refusal(r, raw, now());
    if (e.until) rest = e.until;
    return e;
  }

  /** One at a time: two of them at once are what services count as misuse. */
  function queued<T>(fn: () => Promise<T>): Promise<T> {
    const p = last.then(fn, fn);
    last = p.catch(() => undefined);
    return p;
  }

  return {
    ask: <T>(method: string, at: string, o: Ask = {}): Promise<Answer<T>> => queued(() => once(method, at, o)) as Promise<Answer<T>>,
    get: async <T>(at: string, query?: Ask["query"]): Promise<T> => ((await queued(() => once("GET", at, { query }))) as Answer<T>).data,
    /**
     * A file, whole or not at all. An address elsewhere (storage a service refers to) gets no token and has to be
     * on the open internet: a service must not be able to point Drift at a machine in the user's own network.
     */
    file: (at: string, max: number, o: { elsewhere?: boolean; open?: (host: string) => boolean } = {}): Promise<Buffer> =>
      queued(async () => {
        if (rest > now()) throw new IssueError("limit", "", rest);
        const url = o.elsewhere ? new URL(at) : new URL(`${base}${at}`);
        if (o.elsewhere ? url.protocol !== "https:" || !(o.open?.(url.hostname) ?? false) : url.origin !== new URL(base).origin) throw new IssueError("bad_address");
        calls.push(now());
        const r = await sendOut(deps.fetch, url.href, { method: "GET", headers: o.elsewhere ? {} : await headers() }, 120_000);
        if (!r.ok) throw refused(r, "");
        if (Number(r.headers.get("content-length") ?? 0) > max) throw new IssueError("too_large");
        const parts: Uint8Array[] = [];
        let n = 0;
        const reader = r.body?.getReader();
        for (let x = await reader?.read(); x && !x.done; x = await reader!.read()) {
          n += x.value.length;
          if (n > max) {
            void reader!.cancel().catch(() => undefined);
            throw new IssueError("too_large");
          }
          parts.push(x.value);
        }
        return Buffer.concat(parts);
      }),
    calls: count,
    restUntil: (): number => rest,
  };
}
