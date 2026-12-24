import type { ErrorCode } from "../../src/shared/team-sync";

/** What the server refused, or why it could not be reached. */
export class TeamError extends Error {
  constructor(readonly code: ErrorCode | "network" | "server", message = "", readonly current?: unknown) {
    super(message || code);
  }
  /** The same request may work later. */
  get later(): boolean {
    return ["network", "server", "unavailable", "internal", "too_many_tries"].includes(this.code);
  }
}

const NO_NETWORK = /ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_ADDRESS_UNREACHABLE|ERR_NETWORK_CHANGED/;

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type Call = <T>(method: string, at: string, body?: unknown, o?: { headers?: Record<string, string>; ms?: number }) => Promise<T>;

export function createApi(doFetch: Fetch, url: string, token: () => string): { call: Call; download: (at: string) => Promise<Buffer> } {
  async function ask(method: string, at: string, body?: unknown, o: { headers?: Record<string, string>; ms?: number } = {}): Promise<Response> {
    const raw = body instanceof Uint8Array;
    let r: Response;
    try {
      r = await doFetch(`${url}${at}`, {
        method,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(o.ms ?? 15_000),
        headers: {
          ...(token() ? { authorization: `Bearer ${token()}` } : {}),
          ...(body === undefined ? {} : { "content-type": raw ? "application/octet-stream" : "application/json" }),
          ...o.headers,
        },
        ...(body === undefined ? {} : { body: raw ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
      });
    } catch (err) {
      const e = err as { code?: string; message?: string; cause?: { code?: string } };
      throw new TeamError(NO_NETWORK.test(`${e.cause?.code ?? e.code ?? ""} ${e.message ?? ""}`) ? "network" : "server", e.cause?.code ?? e.message);
    }
    if (r.ok) return r;
    const e = (await r.json().catch(() => null)) as { error?: ErrorCode; message?: string; current?: unknown } | null;
    // A proxy in front answers in its own words.
    if (!e?.error) throw new TeamError("server", `HTTP ${r.status}`);
    throw new TeamError(e.error, e.message, e.current);
  }
  return {
    async call<T>(method: string, at: string, body?: unknown, o?: { headers?: Record<string, string>; ms?: number }) {
      const text = await (await ask(method, at, body, o)).text();
      try {
        return (text ? JSON.parse(text) : null) as T;
      } catch {
        throw new TeamError("server", "not a Drift server");
      }
    },
    download: async (at) => Buffer.from(await (await ask("GET", at, undefined, { ms: 300_000 })).arrayBuffer()),
  };
}
