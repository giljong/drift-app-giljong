import type http from "node:http";
import { Readable, PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { createAiRelay } from "../electron/ai-relay";
import { agentOf, cleanBaseUrl, connectionState, CONNECTION_PRESETS, normalizeConnections, type Connection } from "../src/shared/connections";

vi.mock("node:fs", () => ({
  existsSync: () => false, mkdirSync: vi.fn(), readFileSync: vi.fn(),
  writeFileSync: vi.fn(), renameSync: vi.fn(),
}));

const key = "test-only-credential";
const relays: ReturnType<typeof createAiRelay>[] = [];
afterEach(() => {
  for (const relay of relays.splice(0)) relay.flush();
});

// 소켓을 열지 않고 실제 중계 핸들러와 모의 제공사를 같은 요청/응답 인터페이스로 연결한다.
function mockServer(handler: http.RequestListener): typeof fetch {
  return async (url, init) => {
    const req = Object.assign(Readable.from([Buffer.from(String(init?.body ?? ""))]), {
      method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers)),
      url: new URL(String(url)).pathname,
    });
    const headers = new Headers();
    let status = 200;
    const res = Object.assign(new PassThrough(), {
      setHeader: (name: string, value: string) => headers.set(name, value),
      writeHead: (code: number, values: Record<string, string>) => {
        status = code;
        for (const [name, value] of Object.entries(values)) headers.set(name, value);
      },
    });
    const chunks: Buffer[] = [];
    res.on("data", chunk => chunks.push(chunk));
    const finished = new Promise<void>((resolve, reject) => {
      res.once("end", resolve);
      res.once("error", reject);
    });
    await handler(req as unknown as http.IncomingMessage, res as unknown as http.ServerResponse);
    await finished;
    return new Response(Buffer.concat(chunks), { status, headers });
  };
}

async function setup(handler: http.RequestListener, overrides: Partial<Connection> = {}, prefix = "") {
  const c: Connection = {
    id: "test", label: "모의 제공사", auth: "bearer", model: "org/test:1", api: "chat",
    prices: { input: 1, cacheRead: 0.5, output: 2 }, ...overrides,
    baseUrl: "https://provider.invalid" + prefix,
  };
  const relay = createAiRelay({ dir: () => "mock", connections: () => [c], key: () => key, fetch: mockServer(handler) });
  relays.push(relay);
  const local = mockServer((req, res) => {
    const u = new URL(req.url!, "http://localhost");
    const [, , token, ...parts] = u.pathname.split("/");
    return relay.handle(req, res, token, "/" + parts.join("/"), u.search);
  });
  const lease = relay.lease(c.id);
  const url = "http://localhost" + lease;
  const post = (path = "/chat/completions", headers = {}) => local(url + path, {
    method: "POST", headers: { authorization: "Bearer local", cookie: "local", ...headers },
    body: JSON.stringify({ model: c.model, messages: [], stream: true, tools: [{ type: "function" }] }),
  });
  return { c, relay, post, lease };
}

it("종료된 OpenCode 세션은 같은 계정의 새 세션이 있어도 중계를 이용하지 못한다", async () => {
  let called = false;
  const { relay, post, lease, c } = await setup((_req, res) => { called = true; res.end(); });
  relay.lease(c.id);
  relay.release(lease);
  expect((await post()).status).toBe(401);
  expect(called).toBe(false);
});

const delta = (part: object) => ({ choices: [{ delta: part }] });
const sse = (res: http.ServerResponse, ...events: object[]) => {
  res.setHeader("content-type", "text/event-stream");
  for (const e of events) res.write("data: " + JSON.stringify(e) + "\n\n");
  res.end("data: [DONE]\n\n");
};

it("기존 연결은 실행기와 설정을 유지하고 채팅 주소에서는 호출 경로만 제거한다", () => {
  const [a, b, c] = normalizeConnections([
    { id: "a", baseUrl: "https://api.deepseek.com/anthropic/v1/messages", model: "m[1m]", effort: "max", smallModel: "m" },
    { id: "b", api: "responses", baseUrl: "https://example.org/v1/responses" },
    { id: "c", api: "chat", baseUrl: "https://example.org/v1/chat/completions/" },
  ]);
  expect(a).toMatchObject({ baseUrl: "https://api.deepseek.com/anthropic", model: "m[1m]", effort: "max", smallModel: "m" });
  expect(b.baseUrl).toBe("https://example.org/v1");
  expect(c.baseUrl).toBe(b.baseUrl);
  expect([a,b,c].map(x => agentOf(x.api))).toEqual(["claude", "codex", "opencode"]);
  expect(cleanBaseUrl("http://example.org", "chat")).toBeNull();
  expect(cleanBaseUrl("https://example.org/v1?key=test", "chat")).toBeNull();
});

it.each(CONNECTION_PRESETS.filter(p => p.preset !== "custom"))("$label 채팅 중계에서 인증 방식과 사용량, 도구, 월 한도를 지킨다", async p => {
  const requests: Array<{ path?: string; headers: http.IncomingHttpHeaders; body: unknown }> = [];
  const prefix = new URL(p.baseUrl).pathname.replace(/\/$/, "");
  const { post, relay, c } = await setup(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, headers: req.headers, body: JSON.parse(body) });
    sse(res, delta({ content: "안녕" }), { choices: [], usage: {
      prompt_tokens: 1000, completion_tokens: 200,
      ...(p.preset === "deepseek" ? { prompt_cache_hit_tokens: 400, prompt_cache_miss_tokens: 600 } : { prompt_tokens_details: { cached_tokens: 400 } }),
    } });
  }, { api: p.api, auth: p.auth, monthlyUsd: 0.001 }, prefix);
  expect((await post("/responses")).status).toBe(404);
  expect((await post("/chat/completions", { origin: "https://example.org" })).status).toBe(401);
  expect(await (await post()).text()).toContain("안녕");
  expect(requests[0].path).toBe(prefix + "/chat/completions");
  expect(requests[0].headers.authorization).toBe(p.auth === "none" ? undefined : "Bearer " + key);
  expect(requests[0].headers.cookie).toBeUndefined();
  expect(requests[0].body).toMatchObject({ stream_options: { include_usage: true }, tools: [{ type: "function" }] });
  expect(relay.use(c.id)).toMatchObject({ input: 600, cacheRead: 400, output: 200, calls: 1 });
  expect(relay.use(c.id).usd).toBeCloseTo(0.0012, 7);
  expect((await post()).status).toBe(402);
  expect((await relay.check(c, key)).error).toBe("budget");
  expect(requests).toHaveLength(1);
});

it("도구 인자 조각을 합치고 모델 목록에서 중복, 잘못된 값, 반사된 키를 제외한다", async () => {
  const { c, relay } = await setup(async (req, res) => {
    if (req.url === "/models") {
      res.end(JSON.stringify({ data: ["org/test:1", key, "bad id", "org/test:1"].map(id => ({ id })) }));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    if (body.includes("READY")) sse(res, delta({ content: "REA" }), delta({ content: "DY" }));
    else if (JSON.parse(body).tools?.[0]?.function?.name === "get_weather") sse(res,
      delta({ tool_calls: [{ index: 0, id: "tool", function: { name: "get_weather", arguments: '{"city":' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: '"Seoul"}' } }] }));
    else sse(res, delta({ content: "red" }));
  });
  const check = await relay.check(c, key);
  expect(check).toMatchObject({ reply: true, stream: true, tools: true, images: true, models: [c.model] });
  expect(connectionState({ ...c, check }, true)).toBe("ready");
});

it("인증 실패 본문과 헤더가 키를 되돌려도 세션과 목록에 노출하지 않는다", async () => {
  const { c, post, relay } = await setup((_req, res) => {
    res.writeHead(401, { "request-id": key });
    res.end(key);
  });
  expect(await relay.listProviderModels(c, key)).toEqual({ models: [], error: "auth" });
  expect(await relay.check(c, key)).toMatchObject({ reply: false, error: "auth" });
  const r = await post();
  expect(r.status).toBe(401);
  expect(r.headers.get("request-id")).toBeNull();
  expect(await r.text()).not.toContain(key);
});

it("일반 텍스트 응답은 도구 사용 가능으로 표시하지 않는다", async () => {
  const { c, relay } = await setup((_req, res) => sse(res, delta({ content: "READY" })));
  const check = await relay.check(c, key);
  expect(connectionState({ ...c, check }, true)).toBe("no_tools");
});

it("일반 응답만 가능한 채팅 모델은 업무용으로 판정하지 않는다", async () => {
  const { c, relay } = await setup((_req, res) => res.end(JSON.stringify({ choices: [{ message: { content: "READY" } }] })));
  const check = await relay.check(c, key);
  expect(check).toMatchObject({ reply: true, stream: false, error: "stream" });
  expect(connectionState({ ...c, check }, true)).toBe("failed");
});

it.each([["anthropic", "/v1/messages"], ["responses", "/responses"]] as const)("기존 %s 경로와 인증을 유지한다", async (api, path) => {
  const requests: unknown[] = [];
  const { post } = await setup((req, res) => {
    requests.push([req.url, req.headers.authorization]);
    res.end("{}");
  }, { api });
  expect((await post(path)).status).toBe(200);
  expect((await post()).status).toBe(404);
  expect(requests).toEqual([[path, "Bearer " + key]]);
});

it("첫 응답으로 월 한도에 도달하면 추가 유료 테스트를 보내지 않는다", async () => {
  let posts = 0;
  const { c, relay } = await setup((req, res) => {
    if (req.method === "GET") return void res.end('{"data":[]}');
    posts++;
    sse(res, delta({ content: "READY" }), { usage: { prompt_tokens: 1000 } });
  }, { monthlyUsd: 0.001 });
  expect(await relay.check(c, key)).toMatchObject({ reply: true, error: "budget" });
  expect(posts).toBe(1);
});

it("모델 오류와 네트워크 오류를 구분하고 원문을 반환하지 않는다", async () => {
  const { c, relay } = await setup((_req, res) => {
    res.writeHead(404, {});
    res.end("model not found " + key);
  });
  expect((await relay.check(c, key)).error).toBe("model");
  const offline = createAiRelay({
    dir: () => "mock", connections: () => [c], key: () => key,
    fetch: async () => { throw new Error(key); },
  });
  expect((await offline.check(c, key)).error).toBe("network");
  expect(await offline.listProviderModels(c, key)).toEqual({ models: [], error: "network" });
});

it("스트리밍 중 제공사가 보낸 오류의 키를 가린다", async () => {
  const { post } = await setup((_req, res) => sse(res, { error: { message: key } }));
  const text = await (await post()).text();
  expect(text).not.toContain(key);
  expect(text).toContain("***");
});

it("모델 목록과 채팅 모두 리디렉션을 거부한다", async () => {
  const { c, relay, post } = await setup((_req, res) => {
    res.writeHead(307, { location: "https://other.invalid" });
    res.end();
  });
  expect((await relay.listProviderModels(c, key)).error).toBe("redirect");
  expect((await post()).status).toBe(502);
});
