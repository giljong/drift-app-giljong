import { createServer, type IncomingMessage, type Server } from "node:http";
import { request, type RequestOptions } from "node:https";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeCertificate } from "../electron/mobile/cert";
import { createPreview } from "../electron/mobile/preview";
import { parseListeners } from "../electron/tasks/dev-servers";
import { cleanPreview, localServer } from "../src/shared/preview";

describe("addresses of a task's page", () => {
  it("understands what people type", () => {
    expect(["5173", "localhost:5173/shop?a=1", " http://127.0.0.1:3000 ", "http://0.0.0.0:8080/", "example.com"].map(cleanPreview))
      .toEqual(["http://localhost:5173/", "http://localhost:5173/shop?a=1", "http://127.0.0.1:3000/", "http://localhost:8080/", "https://example.com/"]);
    for (const bad of ["", "file:///etc/passwd", "javascript:alert(1)", "http://me:pw@localhost:1", "two words", null]) expect(cleanPreview(bad)).toBeNull();
  });

  it("passes on only what this computer serves itself", () => {
    expect(localServer("http://localhost:5173/shop")).toEqual({ host: "localhost", port: 5173, path: "/shop" });
    expect(localServer("http://[::1]:3000/")).toMatchObject({ host: "::1", port: 3000 });
    for (const no of ["https://localhost:1/", "http://192.168.0.1/", "http://localhost.evil.com/", "http://169.254.169.254/", undefined]) expect(localServer(no)).toBeNull();
  });

  it("reads which process listens where", () => {
    expect([...parseListeners("p10\nf12\nn*:5173\nf13\nn[::1]:5173\nf14\nn127.0.0.1:24678\np11\nn*:80\n")]).toEqual([[10, [5173, 24678]], [11, [80]]]);
  });
});

describe("the page on a phone", () => {
  const cert = makeCertificate();
  let dev: Server;
  let got: IncomingMessage[] = [];
  let url: string | undefined;
  let allowed = true;
  let clock = 0;
  let p: ReturnType<typeof createPreview>;

  const call = (port: number, path: string, o: RequestOptions = {}): Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }> =>
    new Promise((resolve, reject) => {
      const r = request({ host: "127.0.0.1", port, path, rejectUnauthorized: false, agent: false, ...o }, (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      });
      r.on("error", reject);
      r.end();
    });
  async function enter(device = "phone", task = "T1"): Promise<{ port: number; cookie: string; at: string }> {
    const o = await p.open(device, task, cert, 0);
    if ("error" in o) throw new Error(o.error);
    const r = await call(o.port, o.path);
    return { port: o.port, cookie: String(r.headers["set-cookie"]).split(";")[0]!, at: r.headers.location! };
  }

  beforeEach(async () => {
    got = [];
    allowed = true;
    clock = 0;
    dev = createServer((req, res) => {
      got.push(req);
      const host = `localhost:${(dev.address() as AddressInfo).port}`;
      if (req.url === "/go") res.writeHead(302, { location: `http://${host}/next`, "set-cookie": ["s=1; Domain=localhost; Path=/", "drift_preview=stolen"] });
      if (req.url === "/dep.js") res.setHeader("cache-control", "max-age=31536000,immutable");
      else if (req.url === "/main.js") res.setHeader("cache-control", "no-cache");
      res.end(`page ${req.url}`);
    });
    dev.on("upgrade", (req, socket) => {
      got.push(req);
      socket.on("error", () => undefined);
      socket.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n");
      socket.on("data", (d) => socket.write(`echo ${d}`));
    });
    await new Promise<void>((r) => dev.listen(0, "127.0.0.1", r));
    url = `http://localhost:${(dev.address() as AddressInfo).port}/shop?x=1`;
    p = createPreview({ url: (t) => (t === "T1" ? url : undefined), allowed: () => allowed, now: () => Date.now() + clock });
  });
  afterEach(() => { p.stop(); dev.closeAllConnections(); dev.close(); });

  it("opens with a ticket that works once, and looks like the own computer to the server", async () => {
    const o = (await p.open("phone", "T1", cert, 0)) as { port: number; path: string };
    const first = await call(o.port, o.path);
    expect(first).toMatchObject({ status: 302, headers: { location: "/shop?x=1" } });
    expect(String(first.headers["set-cookie"])).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    expect((await call(o.port, o.path)).status).toBe(403);
    const cookie = String(first.headers["set-cookie"]).split(";")[0]!;
    const host = new URL(url!).host;
    const r = await call(o.port, "/a", { headers: { cookie: `${cookie}; mine=1`, origin: `https://127.0.0.1:${o.port}` } });
    expect(r.body).toBe("page /a");
    expect(got.at(-1)!.headers).toMatchObject({ host, origin: `http://${host}`, cookie: "mine=1" });
    const go = await call(o.port, "/go", { headers: { cookie } });
    expect(go.headers.location).toBe("/next");
    expect(go.headers["set-cookie"]).toEqual(["s=1; Path=/"]);
    // Code that can change is never kept on the phone, the rest is.
    expect((await call(o.port, "/main.js", { headers: { cookie } })).headers["cache-control"]).toBe("no-store");
    expect((await call(o.port, "/dep.js", { headers: { cookie } })).headers["cache-control"]).toMatch(/immutable/);
  });

  it("shows nothing without a ticket, after a minute, for another task or another computer", async () => {
    const o = (await p.open("phone", "T1", cert, 0)) as { port: number; path: string };
    expect((await call(o.port, "/")).status).toBe(403);
    expect((await call(o.port, "/", { headers: { cookie: "drift_preview=guess" } })).status).toBe(403);
    clock = 61_000;
    expect((await call(o.port, o.path)).status).toBe(403);
    expect(await p.open("phone", "T2", cert, 0)).toEqual({ error: "no_preview" });
    url = "http://192.168.0.1/";
    expect(await p.open("phone", "T1", cert, 0)).toEqual({ error: "no_preview" });
    expect(got).toHaveLength(0);
  });

  it("carries live updates and cuts them when the phone may no longer see the page", async () => {
    const { port, cookie } = await enter();
    const socket = await new Promise<import("node:stream").Duplex>((resolve, reject) => {
      const r = request({ host: "127.0.0.1", port, path: "/hmr", rejectUnauthorized: false, headers: { cookie, connection: "Upgrade", upgrade: "websocket" } });
      r.on("upgrade", (_res, s) => resolve(s));
      r.on("response", (x) => reject(new Error(String(x.statusCode))));
      r.on("error", reject);
      r.end();
    });
    const heard = new Promise<string>((r) => socket.once("data", (d) => r(String(d))));
    socket.write("hi");
    expect(await heard).toBe("echo hi");
    const closed = new Promise<void>((r) => socket.once("close", () => r()));
    allowed = false;
    p.check();
    await closed;
    allowed = true;
    expect((await call(port, "/", { headers: { cookie } })).status).toBe(403);
  });

  it("ends when the address changes, and one phone has one page", async () => {
    const a = await enter();
    const b = await enter("other");
    const c = await enter();
    expect([p.isOpen("phone", "T1"), p.isOpen("phone", "T2"), p.isOpen("nobody", "T1")]).toEqual([true, false, false]);
    expect((await call(a.port, "/", { headers: { cookie: a.cookie } })).status).toBe(403);
    expect((await call(c.port, "/", { headers: { cookie: c.cookie } })).status).toBe(200);
    url = url!.replace("/shop", "/cart");
    expect(p.isOpen("phone", "T1")).toBe(false);
    expect((await call(b.port, "/", { headers: { cookie: b.cookie } })).status).toBe(403);
  });

  it("says when the server is not running", async () => {
    const { port, cookie } = await enter();
    dev.closeAllConnections();
    await new Promise<void>((r) => dev.close(() => r()));
    expect(await call(port, "/", { headers: { cookie } })).toMatchObject({ status: 502, headers: { "x-drift-preview": "not_running" } });
  });
});
