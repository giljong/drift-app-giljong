import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAiRelay } from "../electron/ai-relay";
import { checkKey, cleanBaseUrl, connectionState, isPrivateHost, normalizeConnections, paysPerCall, type Connection } from "../src/shared/connections";
import { chooseProfile, strengthOf, weightOf, type RouteFacts, type RouteNeed } from "../src/shared/routing";
import { normalizeSettings, type AgentProfile } from "../src/shared/task-core";

const KEY = "sk-secret-123456";
const closers: Array<() => void> = [];
afterEach(() => { closers.splice(0).forEach((f) => f()); });

async function listen(handler: http.RequestListener): Promise<string> {
  const s = http.createServer(handler);
  await new Promise<void>((r) => { s.listen(0, "127.0.0.1", r); });
  closers.push(() => { s.closeAllConnections(); s.close(); });
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const body = async (req: http.IncomingMessage): Promise<string> => {
  let s = "";
  for await (const b of req) s += b;
  return s;
};
const sse = (res: http.ServerResponse, ...events: object[]): void => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join(""));
};
const text = (s: string) => ({ type: "content_block_delta", delta: { type: "text_delta", text: s } });
const start = (input: number, cached = 0) => ({ type: "message_start", message: { usage: { input_tokens: input, cache_read_input_tokens: cached, output_tokens: 1 } } });
const end = (output: number) => ({ type: "message_delta", usage: { output_tokens: output } });

/** A relay in front of a fake service. */
async function setup(service: http.RequestListener, more: Partial<Connection> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "drift-relay-"));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  const [c] = normalizeConnections([{ id: "svc", label: "Svc", api: "anthropic", baseUrl: await listen(service), auth: "bearer", model: "m-1", prices: { input: 1, cacheRead: 0.1, output: 2 }, ...more }]) as [Connection];
  const relay = createAiRelay({ dir: () => dir, connections: () => [c], key: () => KEY });
  closers.push(relay.flush);
  const base = await listen((req, res) => {
    const u = new URL(req.url!, "http://x");
    const m = u.pathname.match(/^\/ai\/([\w-]+)(\/.*)$/)!;
    void relay.handle(req, res, m[1]!, m[2]!, u.search);
  });
  return { c, relay, dir, url: base + relay.lease("svc"), base };
}
const post = (url: string, headers: Record<string, string> = {}) => fetch(`${url}/v1/messages?beta=true`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ model: "m-1" }) });

describe("AI relay", () => {
  it("adds the key, passes the stream through and counts tokens and cost", async () => {
    const seen: http.IncomingHttpHeaders[] = [];
    const s = await setup((req, res) => { seen.push(req.headers); sse(res, start(1000, 5000), text("hi"), end(500)); });
    const r = await post(s.url, { authorization: "Bearer drift-local", "anthropic-beta": "b1", cookie: "c=1" });
    expect(await r.text()).toContain('"text":"hi"');
    expect(seen[0]).toMatchObject({ authorization: `Bearer ${KEY}`, "anthropic-beta": "b1", "anthropic-version": "2023-06-01" });
    expect(seen[0]!.cookie).toBeUndefined();
    expect(s.relay.use("svc")).toMatchObject({ calls: 1, input: 1000, cacheRead: 5000, output: 500, usd: 0.0025 });
    s.relay.flush();
    expect(createAiRelay({ dir: () => s.dir, connections: () => [], key: () => "" }).use("svc").calls).toBe(1);
  });

  it("is closed to anything but a session's own calls", async () => {
    let hits = 0;
    const s = await setup((_q, res) => { hits++; res.end("{}"); });
    expect((await post(`${s.base}/ai/wrong`)).status).toBe(401);
    expect((await post(s.url, { origin: "https://evil.example" })).status).toBe(401);
    expect((await fetch(`${s.url}/v1/files`)).status).toBe(404);
    s.relay.forget("svc");
    expect((await post(s.url)).status).toBe(401);
    expect(hits).toBe(0);
  });

  it("never follows a redirect and hides the key in the service's error", async () => {
    let to = "";
    const other = await listen((_q, res) => { to = "reached"; res.end("{}"); });
    const s = await setup((req, res) => {
      if (to === "error") { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: `bad key ${KEY}` } })); return; }
      res.writeHead(302, { location: other }); res.end();
    });
    expect((await post(s.url)).status).toBe(502);
    expect(to).toBe("");
    to = "error";
    const r = await post(s.url);
    expect(r.status).toBe(401);
    expect(await r.text()).toContain("bad key ***");
  });

  it("stops at the month's limit without calling the service", async () => {
    let hits = 0;
    const s = await setup((_q, res) => { hits++; sse(res, start(1_000_000), end(1)); }, { monthlyUsd: 0.5 });
    await (await post(s.url)).text();
    const r = await post(s.url);
    expect([r.status, hits]).toEqual([402, 1]);
    expect(await r.text()).toContain("billing_error");
    expect(s.relay.overLimit(s.c)).toBe(true);
  });

  it("checks what the service can do by asking it", async () => {
    const service = (tools: boolean): http.RequestListener => (req, res) => {
      void (async () => {
        if (req.method === "GET") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ data: [{ id: "m-1" }, { id: "m-2" }] })); return; }
        const b = await body(req);
        expect(req.headers.authorization).toBe(`Bearer ${KEY}`);
        if (b.includes("READY")) sse(res, start(5), text("REA"), text("DY"), end(2));
        else if (b.includes("get_weather")) sse(res, start(5), tools ? { type: "content_block_start", content_block: { type: "tool_use", name: "get_weather" } } : text("Sunny, I guess"), end(2));
        else { res.writeHead(400); res.end(JSON.stringify({ error: { message: "no images here" } })); }
      })();
    };
    const good = await setup(service(true));
    const check = await good.relay.check(good.c, KEY);
    expect(check).toMatchObject({ reply: true, stream: true, tools: true, images: false, models: ["m-1", "m-2"] });
    expect(connectionState({ ...good.c, check }, true)).toBe("ready");
    const chat = await setup(service(false));
    expect(connectionState({ ...chat.c, check: await chat.relay.check(chat.c, KEY) }, true)).toBe("no_tools");
    const dead = await setup((_q, res) => { res.writeHead(401); res.end(JSON.stringify({ error: { message: `no ${KEY}` } })); });
    const bad = await dead.relay.check(dead.c, KEY);
    expect(bad).toMatchObject({ reply: false, error: "HTTP 401 no ***" });
    expect(connectionState({ ...dead.c, check: bad }, true)).toBe("failed");
  });
});

describe("connections", () => {
  it("accepts https anywhere and plain http only on the own network", () => {
    expect(cleanBaseUrl("https://api.example.com/anthropic/v1/messages")).toBe("https://api.example.com/anthropic");
    expect(cleanBaseUrl("https://api.example.com/v1/responses", "responses")).toBe("https://api.example.com/v1");
    expect(cleanBaseUrl("http://192.168.0.5:8000/")).toBe("http://192.168.0.5:8000");
    for (const bad of ["http://api.example.com", "https://u:p@api.example.com", "ftp://x", "https://api.example.com?key=1", ""]) expect(cleanBaseUrl(bad)).toBeNull();
    expect(isPrivateHost("172.32.0.1")).toBe(false);
    expect(isPrivateHost("10.example.com")).toBe(false);
  });

  it("a check for another model does not count, and every service gets an AI to pick", () => {
    const raw = { id: "ds", label: "DS", api: "responses", baseUrl: "https://a.example", auth: "bearer", model: "one" };
    const check = { at: 1, of: checkKey(raw as Connection), reply: true, stream: true, tools: true, images: null, ms: 1 };
    expect(normalizeConnections([{ ...raw, check }])[0]!.check).toBeTruthy();
    expect(normalizeConnections([{ ...raw, model: "two", check }])[0]!.check).toBeUndefined();
    const s = normalizeSettings({ connections: [raw] });
    expect(s.profiles.find((p) => p.connection === "ds")).toMatchObject({ id: "ai-ds", agent: "codex", label: "DS" });
    // Without its service a profile would run on the user's normal login.
    expect(normalizeSettings({ profiles: s.profiles }).profiles.some((p) => p.id === "ai-ds")).toBe(false);
    expect(paysPerCall(s.connections[0]!)).toBe(true);
    expect(JSON.stringify(normalizeSettings({ connections: [{ ...raw, key: KEY }] }))).not.toContain(KEY);
  });
});

describe("automatic choice", () => {
  const p = (id: string, agent: AgentProfile["agent"], more: Partial<AgentProfile> = {}): AgentProfile => ({ id, label: id, agent, runtime: { kind: "local" }, ...more });
  const haiku = p("haiku", "claude", { model: "haiku" });
  const opus = p("opus", "claude", { model: "opus" });
  const codex = p("codex", "codex");
  const paid = p("ds", "claude", { connection: "ds", configDir: "/svc", strength: "strong" });
  const facts = (o: Partial<RouteFacts> = {}): RouteFacts => ({ usable: () => true, paid: (x) => x.id === "ds", images: () => undefined, accounts: {}, busy: {}, history: [], now: 0, ...o });
  const need = (text: string, o: Partial<RouteNeed> = {}): RouteNeed => ({ role: "lead", kind: "dev", text, ...o });
  const pick = (n: RouteNeed, f = facts(), from = [haiku, opus, codex, paid]) => chooseProfile(from, n, f)?.profile.id;

  it("matches the difficulty", () => {
    expect(weightOf(need("오타를 고쳐줘"))).toBe("light");
    expect(pick(need("오타를 고쳐줘"))).toBe("haiku");
    expect(pick(need("로그인 버튼을 눌렀을 때 회원 정보를 불러와 화면에 보여주고 실패하면 다시 시도할 수 있게 해줘"))).toBe("codex");
    expect(pick(need("결제 모듈 구조 개선과 데이터 마이그레이션"))).toBe("opus");
    expect(strengthOf({ model: "deepseek-flash[1m]" })).toBe("fast");
  });

  it("never uses a paid service on its own unless the user allowed it", () => {
    expect(pick(need("대규모 아키텍처 설계"), facts(), [paid])).toBeUndefined();
    expect(pick(need("대규모 아키텍처 설계"), facts(), [{ ...paid, auto: true }])).toBe("ds");
    expect(pick(need("오타"), facts(), [{ ...haiku, auto: false }, codex])).toBe("codex");
  });

  it("asks another AI for the second opinion and leaves used-up accounts alone", () => {
    expect(pick(need("코드 검토", { role: "review", author: codex }), facts(), [codex, p("claude", "claude")])).toBe("claude");
    expect(pick(need("화면 확인", { role: "qa-ui" }), facts({ images: (x) => x.id !== "codex" }), [codex, haiku])).toBe("haiku");
    expect(pick(need("보통 업무", {}), facts({ usable: (x) => x.id === "opus" }))).toBe("opus");
  });
});
