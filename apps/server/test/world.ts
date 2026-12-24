import { createHash, createSign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { io, type Socket } from "socket.io-client";
import { createApp } from "../src/app.js";
import { Auth } from "../src/auth.js";
import { readConfig } from "../src/config.js";
import { Db } from "../src/db.js";
import type { LoginResult, SyncPage } from "../src/protocol.js";
import { workspaces } from "../src/schema.js";

export const DATABASE = process.env.TEST_DATABASE_URL ?? "";
export const PASSWORD = "correct horse battery";
export const uid = (): string => randomUUID();
export type Reply = { status: number; body: any };

/** A whole server on its own database. */
export async function world(env: Record<string, string> = {}) {
  const name = `t_${randomBytes(6).toString("hex")}`;
  const admin = async (sql: string): Promise<void> => {
    const c = new pg.Client({ connectionString: DATABASE });
    await c.connect();
    await c.query(sql).finally(() => c.end());
  };
  await admin(`create database ${name}`);
  const url = new URL(DATABASE);
  url.pathname = `/${name}`;
  const dataDir = mkdtempSync(path.join(tmpdir(), "drift-server-"));
  const port = await freePort();
  const app = await createApp(readConfig({ DATABASE_URL: url.href, PORT: String(port), PUBLIC_URL: `http://127.0.0.1:${port}`, DATA_DIR: dataDir, MAX_FILE_MB: "1", ...env }), []);
  const db = app.get(Db);
  await db.migrate();
  await app.listen(port, "127.0.0.1");
  const base = `http://127.0.0.1:${port}`;
  const sockets: Socket[] = [];

  async function call(token: string | null, method: string, at: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const raw = body instanceof Uint8Array;
    const r = await fetch(`${base}${at}`, {
      method, redirect: "manual",
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": raw ? "application/octet-stream" : "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: raw ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
    });
    const text = await r.text();
    let out: unknown = text;
    try { out = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: r.status, body: out };
  }
  const auth = app.get(Auth);
  const w = {
    base, call, db, auth, app, dataDir,
    invite: async (workspaceId: string) => (await auth.newCode("invite", { workspaceId })).code,
    workspace: async (name = "Team") => (await db.q.insert(workspaces).values({ name }).returning({ id: workspaces.id }))[0]!.id,
    /** A new account in a workspace. */
    async person(name: string, workspaceId: string) {
      const r = await call(null, "POST", "/api/auth/join", { code: await w.invite(workspaceId), email: `${name}@example.test`, name, password: PASSWORD, device: `${name}'s PC` });
      if (r.status !== 201) throw new Error(JSON.stringify(r));
      const login = r.body as LoginResult;
      const at = `/api/workspaces/${workspaceId}`;
      return {
        ...login, id: login.user.id,
        get: (p: string) => call(login.token, "GET", p),
        post: (p: string, b: unknown = {}) => call(login.token, "POST", p, b),
        patch: (p: string, b: unknown) => call(login.token, "PATCH", p, b),
        del: (p: string) => call(login.token, "DELETE", p),
        put: (p: string, b: Uint8Array, file: string) => call(login.token, "PUT", p, b, { "x-file-name": encodeURIComponent(file) }),
        sync: async (since = 0) => (await call(login.token, "GET", `${at}/sync?since=${since}`)).body as SyncPage,
        at,
      };
    },
    /** A connected client that writes down what it hears. */
    async listen(token: string) {
      const s = io(base, { transports: ["websocket"], auth: { token }, reconnection: false, forceNew: true });
      sockets.push(s);
      const heard: Array<[string, any]> = [];
      s.onAny((ev: string, d: unknown) => heard.push([ev, d]));
      s.on("disconnect", () => heard.push(["disconnect", null]));
      await new Promise<void>((ok, no) => { s.once("connect", ok); s.once("connect_error", no); });
      const until = async (test: (h: typeof heard) => boolean): Promise<void> => {
        for (let n = 0; n < 200; n++) {
          if (test(heard)) return;
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error(`not heard: ${JSON.stringify(heard)}`);
      };
      await until((h) => h.some(([e]) => e === "presence"));
      return { s, heard, until };
    },
    async close() {
      sockets.forEach((s) => s.disconnect());
      await app.close();
      await admin(`drop database ${name} with (force)`);
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return w;
}
export type World = Awaited<ReturnType<typeof world>>;

export function freePort(): Promise<number> {
  return new Promise((r) => {
    const s = http.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => r(port));
    });
  });
}

/** An identity provider that signs real tokens. `who` decides who has signed in. */
export async function provider(clientId: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const port = await freePort();
  const issuer = `http://127.0.0.1:${port}`;
  const p = { issuer, who: {} as Record<string, unknown>, asked: null as URLSearchParams | null, close: () => server.close() };
  const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
  const server = http.createServer((req, res) => {
    const u = new URL(req.url!, issuer);
    const json = (o: unknown, status = 200): void => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (u.pathname === "/.well-known/openid-configuration")
      return json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, id_token_signing_alg_values_supported: ["RS256"], response_types_supported: ["code"], subject_types_supported: ["public"] });
    if (u.pathname === "/jwks") return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k", alg: "RS256", use: "sig" }] });
    if (u.pathname === "/authorize") {
      p.asked = u.searchParams;
      res.writeHead(302, { location: `${u.searchParams.get("redirect_uri")}?code=c1&state=${u.searchParams.get("state")}` });
      return res.end();
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const f = new URLSearchParams(body);
      if (createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url") !== p.asked?.get("code_challenge")) return json({ error: "invalid_grant" }, 400);
      const now = Math.floor(Date.now() / 1000);
      const head = `${b64({ alg: "RS256", kid: "k" })}.${b64({ iss: issuer, aud: clientId, iat: now, exp: now + 300, nonce: p.asked?.get("nonce"), ...p.who })}`;
      json({ access_token: "a", token_type: "Bearer", id_token: `${head}.${createSign("RSA-SHA256").update(head).sign(privateKey, "base64url")}` });
    });
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  return p;
}
