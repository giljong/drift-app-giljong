/**
 * Drift as a client of a service's MCP server (streamable HTTP). Tools are called by Drift itself: no AI runs for a
 * list or a search. What there is to call follows from the server's own list, and only the tools an adapter
 * names can be called at all, each as reading or as writing.
 */
import { IssueError, MAX_JSON, refusal, sendOut, type Fetch } from "./http";

export type Tool = { name: string; inputSchema?: { properties?: Record<string, unknown>; required?: string[] }; annotations?: { readOnlyHint?: boolean } };
export type Args = Record<string, unknown>;
export type McpDeps = { fetch: Fetch; version: string; now?: () => number };
type Rpc = { id?: unknown; result?: Record<string, unknown>; error?: { code?: number; message?: string }; method?: string };

const HOUR = 3_600_000;
const PROTOCOL = "2025-06-18";

/** What a tool says went wrong, in the words the rest of Drift knows. Servers differ; the most telling words win. */
export function toolError(said: string): IssueError {
  const s = said.slice(0, 2000);
  const is = (re: RegExp): boolean => re.test(s);
  const why = s.replace(/\s+/g, " ").slice(0, 200);
  if (is(/rate.?limit|too many requests|\b429\b/i)) return new IssueError("limit", why);
  if (is(/not_authed|invalid_auth|token_(revoked|expired)|account_inactive|invalid.?token|\b401\b/i)) return new IssueError("auth", why);
  if (is(/premium|payment required|upgrade (your|to)|paid plan|\b402\b/i)) return new IssueError("paid", why);
  if (is(/missing_scope|not_in_channel|forbidden|permission|not authorized|restricted|access.?denied|\b403\b/i)) return new IssueError("denied", why);
  if (is(/not.?found|does not exist|unknown object|no longer exists|\b404\b/i)) return new IssueError("gone", why);
  if (is(/server_error|internal.?error|unexpected error|\b50[0-4]\b/i)) return new IssueError("server", why);
  return new IssueError("bad_request", why);
}

export function createMcp(url: string, token: (renew: boolean) => Promise<string>, may: { read: string[]; write: string[] }, deps: McpDeps) {
  const now = deps.now ?? Date.now;
  const calls: number[] = [];
  let last: Promise<unknown> = Promise.resolve();
  let rest = 0;
  let session = "";
  let version = "";
  let ready = false;
  let known: Map<string, Tool> | null = null;
  let n = 0;

  function count(): number {
    while (calls.length && calls[0]! < now() - HOUR) calls.shift();
    return calls.length;
  }

  /** The answer to `id` out of a plain reply or a stream of events; what else the server says is not for Drift. */
  async function answer(r: Response, id: number): Promise<Rpc> {
    const pick = (raw: string): Rpc | null => {
      let o: unknown;
      try { o = JSON.parse(raw); } catch { return null; }
      return ((Array.isArray(o) ? o : [o]) as Rpc[]).find((x) => x?.id === id && (x.result || x.error)) ?? null;
    };
    if (!/text\/event-stream/i.test(r.headers.get("content-type") ?? "")) {
      const raw = await r.text();
      if (raw.length > MAX_JSON) throw new IssueError("too_large");
      const got = pick(raw);
      if (!got) throw new IssueError("bad_address");
      return got;
    }
    const reader = r.body!.getReader();
    const text = new TextDecoder();
    let left = "";
    let size = 0;
    try {
      for (;;) {
        const x = await reader.read();
        size += x.value?.length ?? 0;
        if (size > MAX_JSON) throw new IssueError("too_large");
        left += x.done ? "\n\n" : text.decode(x.value, { stream: true });
        const events = left.replace(/\r\n?/g, "\n").split("\n\n");
        left = events.pop()!;
        for (const e of events) {
          const got = pick(e.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n"));
          if (got) return got;
        }
        if (x.done) throw new IssueError("server", "no answer");
      }
    } finally {
      void reader.cancel().catch(() => undefined);
    }
  }

  async function post(method: string, params: Args | undefined, again = true, renew = false): Promise<Record<string, unknown>> {
    if (rest > now()) throw new IssueError("limit", "", rest);
    const id = method.startsWith("notifications/") ? undefined : ++n;
    calls.push(now());
    count();
    const r = await sendOut(deps.fetch, url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await token(renew)}`, accept: "application/json, text/event-stream", "content-type": "application/json",
        ...(session ? { "mcp-session-id": session } : {}), ...(version ? { "mcp-protocol-version": version } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, ...(params ? { params } : {}) }),
    }, 60_000);
    if (r.status === 401 && !renew) {
      // Run out before its time, or withdrawn: a fresh one tells which.
      void r.body?.cancel().catch(() => undefined);
      return post(method, params, again, true);
    }
    if (r.status === 404 && session && again && method !== "initialize") {
      // The server has forgotten the session. It refused before doing anything, so asking again is safe.
      void r.body?.cancel().catch(() => undefined);
      session = version = "";
      ready = false;
      known = null;
      await begin();
      return post(method, params, false);
    }
    if (!r.ok) {
      const e = refusal(r, await r.text(), now());
      if (e.until) rest = e.until;
      throw e;
    }
    const sid = r.headers.get("mcp-session-id");
    if (method === "initialize" && sid && /^[\x21-\x7e]{1,500}$/.test(sid)) session = sid;
    if (id === undefined) {
      void r.body?.cancel().catch(() => undefined);
      return {};
    }
    const a = await answer(r, id);
    if (a.error) throw toolError(a.error.message ?? "");
    return a.result ?? {};
  }
  async function begin(): Promise<void> {
    if (ready) return;
    const r = await post("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "Drift", version: deps.version } });
    version = typeof r.protocolVersion === "string" ? r.protocolVersion : PROTOCOL;
    ready = true;
    await post("notifications/initialized", undefined).catch(() => undefined);
  }
  async function list(): Promise<Map<string, Tool>> {
    if (known) return known;
    await begin();
    const all = new Map<string, Tool>();
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const r = await post("tools/list", cursor ? { cursor } : {});
      for (const t of Array.isArray(r.tools) ? (r.tools as Tool[]) : []) if (typeof t?.name === "string") all.set(t.name, t);
      cursor = typeof r.nextCursor === "string" && r.nextCursor ? r.nextCursor : undefined;
      if (!cursor) break;
    }
    return (known = all);
  }
  /** One at a time, as with every service. */
  function queued<T>(fn: () => Promise<T>): Promise<T> {
    const p = last.then(fn, fn);
    last = p.catch(() => undefined);
    return p;
  }
  /**
   * Fits what Drift wants to say to what the tool takes. "a|b": the first name the tool knows. A name ending in "!"
   * has to be there, others are left out when the tool does not have them.
   */
  function fit(t: Tool, args: Args): Args {
    const props = t.inputSchema?.properties;
    const out: Args = {};
    for (const [k, v] of Object.entries(args)) {
      if (v === undefined || v === "") continue;
      const names = k.replace(/!$/, "").split("|");
      const name = props && Object.keys(props).length ? names.find((x) => x in props) : names[0];
      if (name) out[name] = v;
      else if (k.endsWith("!")) throw new IssueError("unsupported", `${t.name}: ${names[0]}`);
    }
    return out;
  }
  async function call(names: string, args: Args, kind: "read" | "write"): Promise<unknown> {
    const tools = await list();
    const t = names.split("|").filter((x) => may[kind].includes(x)).map((x) => tools.get(x)).find(Boolean);
    if (!t) throw new IssueError("unsupported", names.split("|")[0]);
    // A tool that has come to change things is not one for reading any more, whatever it is called.
    if (kind === "read" && t.annotations?.readOnlyHint === false) throw new IssueError("unsupported", t.name);
    const r = await post("tools/call", { name: t.name, arguments: fit(t, args) });
    const text = (Array.isArray(r.content) ? (r.content as Array<{ type?: string; text?: string }>) : []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
    if (r.isError) {
      const e = toolError(text);
      if (e.code === "limit") { rest = now() + 60_000; throw new IssueError("limit", e.message, rest); }
      throw e;
    }
    if (r.structuredContent && typeof r.structuredContent === "object") return r.structuredContent;
    try { return JSON.parse(text); } catch { return text; }
  }

  return {
    /** Names of the tools an adapter uses that this server offers to this account. */
    offered: (): Promise<Set<string>> => queued(async () => new Set([...(await list()).keys()].filter((x) => may.read.includes(x) || may.write.includes(x)))),
    schema: (name: string): Promise<Tool | undefined> => queued(async () => (await list()).get(name)),
    read: (names: string, args: Args = {}): Promise<unknown> => queued(() => call(names, args, "read")),
    write: (names: string, args: Args = {}): Promise<unknown> => queued(() => call(names, args, "write")),
    calls: count,
    /** Asks for the tools anew: a plan or a permission may have changed. */
    again: (): void => { known = null; },
    restUntil: (): number => rest,
  };
}
export type Mcp = ReturnType<typeof createMcp>;
