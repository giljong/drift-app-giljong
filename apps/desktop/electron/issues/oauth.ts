/**
 * Signing in to a service's own MCP server in the browser: OAuth 2.1 with PKCE and an answer on this computer only.
 * What the user types goes to the service's page and never through Drift. Drift ships without a client secret:
 * where a service wants its clients registered beforehand, the user or their company registers one.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpService } from "../../src/shared/issues";
import { CALLBACK_PORT, slackScopes } from "../../src/shared/issues";
import { IssueError, reasonOf, sendOut, type Fetch } from "./http";

/** What a sign-in left behind. Lives in the key store as a whole. */
export type Grant = { access: string; refresh?: string; until?: number; scope?: string; clientId: string; clientSecret?: string; token: string; revoke?: string };
/** What the token's answer said about who signed in, for services whose tools do not tell. */
export type Hint = { userId?: string; userName?: string; spaceId?: string; spaceName?: string };
type Endpoints = { issuer: string; authorize: string; token: string; register?: string; revoke?: string };

type Place = {
  /** Address of the MCP server. */
  url: string;
  /** Where its sign-in is described, and the hosts it may send the user and the token to. */
  meta: string;
  hosts: string[];
  resource: string;
  scope: (o: { write: boolean; dm: boolean }) => string;
};
/** Fixed here and not to be typed in: a token must never go to an address somebody was talked into. */
export const PLACES: Record<McpService, Place> = {
  asana: { url: "https://mcp.asana.com/v2/mcp", meta: "https://app.asana.com/.well-known/oauth-authorization-server", hosts: ["app.asana.com"], resource: "https://mcp.asana.com/v2", scope: () => "" },
  slack: {
    url: "https://mcp.slack.com/mcp", meta: "https://mcp.slack.com/.well-known/oauth-authorization-server", hosts: ["slack.com", "mcp.slack.com"], resource: "https://mcp.slack.com",
    scope: ({ write, dm }) => slackScopes({ write, dm }).join(" "),
  },
  linear: { url: "https://mcp.linear.app/mcp", meta: "https://mcp.linear.app/.well-known/oauth-authorization-server", hosts: ["mcp.linear.app", "linear.app"], resource: "https://mcp.linear.app/mcp", scope: ({ write }) => (write ? "read write" : "read") },
  notion: { url: "https://mcp.notion.com/mcp", meta: "https://mcp.notion.com/.well-known/oauth-authorization-server", hosts: ["mcp.notion.com"], resource: "https://mcp.notion.com/mcp", scope: () => "" },
};

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const b64 = (b: Buffer): string => b.toString("base64url");

async function endpoints(fetch: Fetch, p: Place): Promise<Endpoints> {
  const r = await sendOut(fetch, p.meta, { headers: { accept: "application/json" } }, 20_000);
  const raw = await r.text();
  if (!r.ok) throw new IssueError("server", `HTTP ${r.status}`);
  let m: Record<string, unknown> = {};
  try { m = rec(JSON.parse(raw)); } catch { /* checked below */ }
  const own = (v: unknown): string => {
    const u = str(v);
    try {
      const x = new URL(u);
      return x.protocol === "https:" && p.hosts.includes(x.hostname) ? u : "";
    } catch { return ""; }
  };
  const e = { issuer: str(m.issuer), authorize: own(m.authorization_endpoint), token: own(m.token_endpoint), register: own(m.registration_endpoint), revoke: own(m.revocation_endpoint) };
  if (!e.authorize || !e.token) throw new IssueError("bad_address");
  return { issuer: e.issuer, authorize: e.authorize, token: e.token, ...(e.register ? { register: e.register } : {}), ...(e.revoke ? { revoke: e.revoke } : {}) };
}

/** The token endpoint's answer. Slack says "ok: false" with a 200. */
async function askToken(fetch: Fetch, url: string, form: Record<string, string>): Promise<Record<string, unknown>> {
  const r = await sendOut(fetch, url, { method: "POST", headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() }, 30_000);
  const raw = await r.text();
  let o: Record<string, unknown> = {};
  try { o = rec(JSON.parse(raw)); } catch { /* a page of a proxy */ }
  if (r.ok && o.ok !== false && !o.error) return o;
  const why = str(o.error) || str(rec(o.error).code);
  if (r.status === 429) throw new IssueError("limit", why);
  if (r.status >= 500) throw new IssueError("server", `HTTP ${r.status}`);
  if (/invalid_client|bad_client|unauthorized_client|invalid_client_id/.test(why)) throw new IssueError("bad_client", why);
  // Everything else: this code or refresh token is not worth anything (any more).
  throw new IssueError("auth", why || reasonOf(raw).slice(0, 200) || `HTTP ${r.status}`);
}

function grantOf(o: Record<string, unknown>, old: Omit<Grant, "access">, now: number): Grant {
  // Slack answers for the person in a part of its own when the app also has a bot.
  const own = rec(o.authed_user);
  const from = str(o.access_token) ? o : own;
  const access = str(from.access_token);
  if (!/^[\x21-\x7e]+$/.test(access)) throw new IssueError("auth");
  const secs = Number(from.expires_in ?? 0);
  const refresh = str(from.refresh_token) || old.refresh;
  const { until: _u, refresh: _r, ...rest } = old;
  return { ...rest, access, ...(refresh ? { refresh } : {}), ...(secs > 0 ? { until: now + secs * 1000 } : {}), ...(str(from.scope) ? { scope: str(from.scope) } : {}) };
}
function hintOf(o: Record<string, unknown>): Hint {
  const team = rec(o.team);
  const user = Object.keys(rec(o.authed_user)).length ? rec(o.authed_user) : rec(o.data);
  const h: Hint = {
    userId: str(user.id) || str(user.gid) || str(o.user_id), userName: str(user.name),
    spaceId: str(team.id) || str(o.team_id) || str(o.workspace_id), spaceName: str(team.name) || str(o.workspace_name),
  };
  return Object.fromEntries(Object.entries(h).filter(([, v]) => v)) as Hint;
}

const PAGE = (ok: boolean, ko: boolean): string => `<!doctype html><meta charset="utf-8"><title>Drift</title><body style="font:16px system-ui;display:grid;place-items:center;min-height:90vh;margin:0"><p>${ok ? (ko ? "Drift로 돌아가세요. 이 창은 닫아도 됩니다." : "Go back to Drift. You can close this window.") : ko ? "연결하지 못했습니다. Drift에서 다시 시도하세요." : "It did not work. Try again in Drift."}</p>`;

/** Waits on this computer for the browser to come back with the one answer that carries `state`. */
async function waiting(port: number, state: string, issuer: string, ko: boolean, signal: AbortSignal): Promise<{ port: number; code: Promise<string>; close: () => void }> {
  let done: (code: string) => void = () => undefined;
  let fail: (e: Error) => void = () => undefined;
  const code = new Promise<string>((a, b) => { done = a; fail = b; });
  code.catch(() => undefined);
  const server: Server = createServer((q, r) => {
    const u = new URL(q.url ?? "/", "http://localhost");
    // Any page can call this address: without the state only Drift and the service know, it is none of ours.
    if (q.method !== "GET" || u.pathname !== "/callback" || u.searchParams.get("state") !== state) return void r.writeHead(404).end();
    const iss = u.searchParams.get("iss");
    const got = u.searchParams.get("code");
    const ok = Boolean(got) && (!iss || !issuer || iss === issuer);
    r.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" }).end(PAGE(ok, ko));
    if (ok) done(got!);
    else fail(new IssueError(u.searchParams.get("error") === "access_denied" ? "cancelled" : "auth", (u.searchParams.get("error_description") ?? u.searchParams.get("error") ?? "").slice(0, 200)));
  });
  const listen = (p: number): Promise<boolean> => new Promise((ok) => { server.once("error", () => ok(false)); server.listen(p, "127.0.0.1", () => ok(true)); });
  if (!(await listen(port))) throw new IssueError("port_busy", String(port));
  // The port is free at once for another try; the page in the browser is still being answered.
  const close = (): void => { server.close(); setTimeout(() => server.closeAllConnections(), 500).unref(); };
  const stop = (): void => fail(new IssueError("cancelled"));
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  const late = setTimeout(stop, 10 * 60_000);
  void code.catch(() => undefined).finally(() => { clearTimeout(late); signal.removeEventListener("abort", stop); });
  return { port: (server.address() as AddressInfo).port, code, close };
}

export type SignIn = { service: McpService; clientId?: string; clientSecret?: string; write: boolean; dm: boolean };
export type OauthDeps = { fetch: Fetch; open: (url: string) => void; ko: () => boolean; now?: () => number; /** For tests. */ port?: number };

export async function signIn(p: SignIn, deps: OauthDeps, signal: AbortSignal): Promise<{ grant: Grant; hint: Hint }> {
  const now = deps.now ?? Date.now;
  const place = PLACES[p.service];
  const e = await endpoints(deps.fetch, place);
  const state = b64(randomBytes(24));
  const verifier = b64(randomBytes(48));
  // A client the user registered has one fixed address to come back to; one made just now takes any free port.
  const back = await waiting(p.clientId ? (deps.port ?? CALLBACK_PORT) : 0, state, e.issuer, deps.ko(), signal);
  try {
    const redirect = p.clientId ? `http://localhost:${back.port}/callback` : `http://127.0.0.1:${back.port}/callback`;
    const scope = place.scope(p);
    let clientId = p.clientId ?? "";
    let clientSecret = p.clientSecret ?? "";
    if (!clientId) {
      if (!e.register) throw new IssueError("bad_client");
      const r = await sendOut(deps.fetch, e.register, {
        method: "POST", headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Drift", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", ...(scope ? { scope } : {}) }),
      }, 30_000);
      const raw = await r.text();
      if (!r.ok) throw new IssueError(r.status === 429 ? "limit" : r.status >= 500 ? "server" : "bad_client", reasonOf(raw));
      const o = rec(JSON.parse(raw));
      clientId = str(o.client_id);
      clientSecret = str(o.client_secret);
      if (!clientId) throw new IssueError("bad_client");
    }
    const url = new URL(e.authorize);
    const q = { response_type: "code", client_id: clientId, redirect_uri: redirect, state, code_challenge: b64(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", resource: place.resource, ...(scope ? { scope } : {}) };
    for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v);
    deps.open(url.href);
    const code = await back.code;
    const o = await askToken(deps.fetch, e.token, { grant_type: "authorization_code", code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, resource: place.resource, ...(clientSecret ? { client_secret: clientSecret } : {}) });
    return { grant: grantOf(o, { clientId, ...(clientSecret ? { clientSecret } : {}), token: e.token, ...(e.revoke ? { revoke: e.revoke } : {}) }, now()), hint: hintOf(o) };
  } finally {
    back.close();
  }
}

/** A new token without the user. "auth" when the service wants them to sign in again. */
export async function renew(service: McpService, g: Grant, fetch: Fetch, now = Date.now()): Promise<Grant> {
  if (!g.refresh) throw new IssueError("auth");
  return grantOf(await askToken(fetch, g.token, { grant_type: "refresh_token", refresh_token: g.refresh, client_id: g.clientId, resource: PLACES[service].resource, ...(g.clientSecret ? { client_secret: g.clientSecret } : {}) }), g, now);
}
/** Tells the service that the sign-in is over. What it answers changes nothing here. */
export async function revoke(g: Grant, fetch: Fetch): Promise<void> {
  if (!g.revoke) return;
  const form = { token: g.refresh ?? g.access, token_type_hint: g.refresh ? "refresh_token" : "access_token", client_id: g.clientId, ...(g.clientSecret ? { client_secret: g.clientSecret } : {}) };
  await sendOut(fetch, g.revoke, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() }, 10_000).catch(() => undefined);
}
