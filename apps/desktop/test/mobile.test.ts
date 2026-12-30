import { X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fingerprint } from "../electron/mobile/cert";
import { createLink, plainReply, type Link, type LinkDeps } from "../electron/mobile/server";
import { createMobileService, shownFiles, type MobileDeps } from "../electron/mobile/service";
import { normalizeSettings } from "../src/shared/task-core";
import { mayDo } from "../src/shared/mobile";
import type { TasksState, TaskView } from "../electron/tasks/service";

let dir = "";
let link: Link;
let ran: Array<{ cmd: string; args: Record<string, unknown>; device: string }> = [];
let rows = [{ id: "T-1", title: "One" }];
let gate: Promise<void> | null = null;
let clock = 0;
const keys = new Map<string, string>();

function make(over: Partial<LinkDeps> = {}): Link {
  return createLink({
    dir: () => dir,
    secrets: { ready: async () => undefined, has: (n) => keys.has(n), get: (n) => keys.get(n) ?? "", set: async (n, v) => { keys.set(n, v); return true; } },
    hostName: "PC", appVersion: "1", addresses: () => ["127.0.0.1"], changed: () => undefined,
    read: { task: (q) => (q.get("id") === "T-1" ? { id: "T-1" } : { error: "not_found" }) },
    file: (q) => (q.get("ref") === "ok" ? path.join(dir, "cert.pem") : null),
    snapshot: () => ({ rows, rest: { decisions: [] } }),
    preview: () => undefined,
    run: async (cmd, args, from) => {
      if (gate) await gate;
      const files = from.uploads(args.files);
      ran.push({ cmd, args: { ...args, got: files?.map((f) => readFileSync(f.path, "utf8")) }, device: from.device });
      return files ? { ok: true, n: ran.length } : { error: "attachment_missing" };
    },
    now: () => Date.now() + clock,
    ...over,
  });
}

/** A resumed TLS session does not show the certificate again. */
const fresh = new https.Agent({ maxCachedSessions: 0 });
type Res = { status: number; body: Record<string, unknown>; pin: string };
function call(method: string, at: string, opts: { token?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: "127.0.0.1", port: link.view().port, path: at, method, rejectUnauthorized: false, agent: fresh, headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...opts.headers } }, (res) => {
      const pin = fingerprint(new X509Certificate((res.socket as import("node:tls").TLSSocket).getPeerCertificate().raw).toString());
      let s = "";
      res.on("data", (c) => (s += c));
      res.on("end", () => resolve({ status: res.statusCode!, body: (s.startsWith("{") ? JSON.parse(s) : {}) as Record<string, unknown>, pin }));
    });
    req.on("error", reject);
    req.end(opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)));
  });
}
function listen(token: string, after = -1, more = ""): Promise<{ events: Array<{ type: string; data: Record<string, unknown> }>; closed: () => boolean; close: () => void }> {
  return new Promise((resolve, reject) => {
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    let closed = false;
    const req = https.request({ host: "127.0.0.1", port: link.view().port, path: `/events?after=${after}${more}`, rejectUnauthorized: false, headers: { authorization: `Bearer ${token}` } }, (res) => {
      let buf = "";
      res.on("data", (c) => {
        buf += c;
        for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
          const m = /^event: (\w+)\ndata: (.*)$/s.exec(buf.slice(0, i));
          buf = buf.slice(i + 2);
          if (m) events.push({ type: m[1]!, data: JSON.parse(m[2]!) as Record<string, unknown> });
        }
      });
      res.on("error", () => undefined);
      res.on("close", () => { closed = true; });
      resolve({ events, closed: () => closed, close: () => req.destroy() });
    });
    req.on("error", reject);
    req.end();
  });
}
const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ok()).toBe(true);
};
const codeNow = (): string => new URL(link.view().pairing!.link).searchParams.get("c")!;
const NONCE = "n".repeat(22);
const ID = (n: number): string => `command-id-000000-${n}`;

async function pair(level = "full", name = "Phone A"): Promise<string> {
  link.beginPairing();
  const answer = call("POST", "/pair", { body: { v: 1, code: codeNow(), nonce: NONCE, name } });
  await until(() => link.view().ask !== null);
  link.answer(link.view().ask!.id, level);
  return String((await answer).body.token);
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "drift-link-"));
  // Away from the port of a running Drift.
  writeFileSync(path.join(dir, "link.json"), JSON.stringify({ port: 20_000 + Math.floor(Math.random() * 20_000) }));
  ran = [];
  gate = null;
  clock = 0;
  rows = [{ id: "T-1", title: "One" }];
  keys.clear();
  link = make();
  await link.set({ on: true });
  expect(link.view()).toMatchObject({ running: true, problem: "" });
});
afterEach(() => link.dispose());

describe("a key the system does not let us read", () => {
  it("keeps the connection off and the certificate as it is, so that paired phones still know this computer", async () => {
    const before = readFileSync(path.join(dir, "cert.pem"), "utf8");
    const own = keys.get("mobile-key");
    link.dispose();
    link = make({ secrets: { ready: async () => undefined, has: () => true, get: () => "", set: async (n, v) => { keys.set(n, v); return true; } } });
    await link.start();
    expect(link.view()).toMatchObject({ on: true, running: false, problem: "secrets" });
    expect(readFileSync(path.join(dir, "cert.pem"), "utf8")).toBe(before);
    expect(keys.get("mobile-key")).toBe(own);
  });
});

describe("a private network turned on later", () => {
  it("reaches paired phones by itself: they reconnect and are told the new address", async () => {
    const at = ["192.168.0.2"];
    link.dispose();
    link = make({ addresses: () => at, pingMs: 20 });
    await link.start();
    const token = await pair();
    const first = await listen(token);
    await new Promise((r) => setTimeout(r, 80));
    expect(first.closed()).toBe(false);
    at.push("100.64.1.2");
    await until(first.closed);
    const again = await listen(token);
    await until(() => again.events.length > 0);
    expect(again.events[0]).toMatchObject({ type: "hello", data: { addresses: ["192.168.0.2", "100.64.1.2"].map((a) => `${a}:${link.view().port}`) } });
    again.close();
  });
});

describe("a computer that listens on one address only", () => {
  it("closes when that address goes, and is back with it", async () => {
    let at = "127.0.0.1";
    link.dispose();
    link = make({ only: () => at, addresses: () => [at].filter(Boolean), pingMs: 20 });
    await link.start();
    const token = await pair();
    const s = await listen(token);
    at = "";
    await until(s.closed);
    await until(() => link.view().problem === "address");
    expect(link.view()).toMatchObject({ on: true, running: false });
    await expect(call("GET", "/here", { token })).rejects.toThrow();
    at = "127.0.0.1";
    await until(() => link.view().running);
    expect((await call("GET", "/here", { token })).status).toBe(200);
  });
});

describe("certificate", () => {
  it("stays the same after a restart, and its key is only in the protected storage", async () => {
    link.beginPairing();
    const pin = new URL(link.view().pairing!.link).searchParams.get("p");
    expect((await call("GET", "/task")).pin).toBe(pin);
    link.dispose();
    link = make();
    await link.start();
    expect((await call("GET", "/task")).pin).toBe(pin);
    expect(keys.get("mobile-key")).toContain("PRIVATE KEY");
    expect(readFileSync(path.join(dir, "cert.pem"), "utf8")).not.toContain("PRIVATE KEY");
  });

  it("stays off without protected storage", async () => {
    link.dispose();
    link = make({ secrets: { ready: async () => undefined, has: () => false, get: () => "", set: async () => false } });
    await link.set({ on: true });
    expect(link.view()).toMatchObject({ running: false, problem: "secrets" });
  });
});

describe("adding a phone", () => {
  it("needs the code and then a yes on the computer, with the same number on both", async () => {
    link.beginPairing();
    const code = codeNow();
    let done = false;
    const answer = call("POST", "/pair", { body: { v: 1, code, nonce: NONCE, name: "My\nphone" } }).then((r) => { done = true; return r; });
    await until(() => link.view().ask !== null);
    expect(link.view().ask).toMatchObject({ name: "My phone", check: expect.stringMatching(/^\d{4}$/) });
    expect(link.view().pairing).toBeNull();
    expect(done).toBe(false);
    link.answer(link.view().ask!.id, "answer");
    const r = await answer;
    expect(r).toMatchObject({ status: 200, body: { level: "answer", name: "PC" } });
    // Only a hash of the token stays here.
    expect(readFileSync(path.join(dir, "link.json"), "utf8")).not.toContain(String(r.body.token).split(".")[1]);
    expect((await call("GET", "/task?id=T-1", { token: String(r.body.token) })).status).toBe(200);
    // The code was for one phone.
    expect((await call("POST", "/pair", { body: { v: 1, code, nonce: NONCE } })).body).toEqual({ error: "expired" });
  });

  it("ends with a no, a wrong code, or too late", async () => {
    link.beginPairing();
    const no = call("POST", "/pair", { body: { v: 1, code: codeNow(), nonce: NONCE } });
    await until(() => link.view().ask !== null);
    link.answer(link.view().ask!.id, null);
    expect(await no).toMatchObject({ status: 403, body: { error: "refused" } });

    link.beginPairing();
    const good = codeNow();
    for (let i = 0; i < 5; i++) expect((await call("POST", "/pair", { body: { v: 1, code: "wrong", nonce: NONCE } })).body).toEqual({ error: "code" });
    expect((await call("POST", "/pair", { body: { v: 1, code: good, nonce: NONCE } })).body).toEqual({ error: "expired" });

    link.beginPairing();
    const late = codeNow();
    clock = 6 * 60_000;
    expect(link.view().pairing).toBeNull();
    expect((await call("POST", "/pair", { body: { v: 1, code: late, nonce: NONCE } })).body).toEqual({ error: "expired" });
    expect(link.view().devices).toEqual([]);
  });
});

describe("who gets in", () => {
  it("nobody without a token, and guessing is stopped", async () => {
    const token = await pair();
    const [id] = token.split(".");
    expect((await call("GET", "/events")).status).toBe(401);
    expect((await call("POST", "/cmd", { body: { id: ID(1), cmd: "act", args: {} } })).status).toBe(401);
    for (let i = 0; i < 8; i++) await call("GET", "/task", { token: `${id}.${"x".repeat(43)}` });
    expect((await call("GET", "/task?id=T-1", { token })).status).toBe(429);
    clock = 61_000;
    expect((await call("GET", "/task?id=T-1", { token })).status).toBe(200);
    expect(ran).toEqual([]);
  });

  it("no web page", async () => {
    const token = await pair();
    await expect(call("GET", "/task?id=T-1", { token, headers: { origin: "https://evil.example" } })).rejects.toThrow();
  });

  it("not after it was removed, and an open connection ends at once", async () => {
    const token = await pair();
    const other = await pair("full", "Phone B");
    const s = await listen(token);
    await until(() => s.events.length > 0);
    expect(link.view().devices.map((d) => d.online)).toEqual([true, false]);
    link.remove(link.view().devices[0]!.id);
    await until(s.closed);
    expect((await call("GET", "/task?id=T-1", { token })).status).toBe(401);
    expect((await call("POST", "/cmd", { token, body: { id: ID(1), cmd: "pause", args: { id: "T-1" } } })).status).toBe(401);
    expect((await call("GET", "/task?id=T-1", { token: other })).status).toBe(200);
    expect(ran).toEqual([]);
  });
});

describe("a phone out of reach", () => {
  it("is not shown as connected although nobody closed the connection, and is again once it answers", async () => {
    link.dispose();
    const told: Array<boolean | undefined> = [];
    link = make({ pingMs: 40, changed: () => told.push(link.view().devices[0]?.online) });
    await link.set({ on: true });
    const token = await pair();
    const s = await listen(token, -1, "&here=1");
    const online = (): boolean => link.view().devices[0]!.online;
    expect(online()).toBe(true);
    await until(() => !online());
    // The screen is told, too, without anybody asking.
    await until(() => told.at(-1) === false);
    expect(s.closed()).toBe(false);
    expect((await call("GET", "/here", { token })).status).toBe(200);
    expect(online()).toBe(true);
    // What happens meanwhile still reaches it over the same connection.
    link.alert({ kind: "done", taskId: "T-1", title: "x", text: "", folder: "" });
    await until(() => s.events.some((e) => e.type === "alert"));
    s.close();
  });
  it("is believed when it is an earlier app, which does not answer pings", async () => {
    link.dispose();
    link = make({ pingMs: 20 });
    await link.set({ on: true });
    const token = await pair();
    const s = await listen(token);
    await new Promise((r) => setTimeout(r, 150));
    expect(link.view().devices[0]!.online).toBe(true);
    expect((await call("GET", "/here")).status).toBe(401);
    s.close();
  });
});

describe("commands", () => {
  it("follow the level given on the computer", async () => {
    expect([mayDo("view", "decide"), mayDo("answer", "decide"), mayDo("answer", "create"), mayDo("full", "create")]).toEqual([false, true, false, true]);
    const token = await pair("view");
    expect((await call("POST", "/cmd", { token, body: { id: ID(1), cmd: "decide", args: {} } })).status).toBe(403);
    link.setLevel(link.view().devices[0]!.id, "answer");
    expect((await call("POST", "/cmd", { token, body: { id: ID(2), cmd: "decide", args: { id: "d" } } })).body).toMatchObject({ ok: true });
    expect((await call("POST", "/cmd", { token, body: { id: ID(3), cmd: "create", args: {} } })).status).toBe(403);
    expect((await call("POST", "/upload?name=a.txt", { token, raw: "x" })).status).toBe(403);
    for (const cmd of ["toString", "settings", "__proto__", ""]) expect((await call("POST", "/cmd", { token, body: { id: ID(4), cmd, args: {} } })).status).toBe(400);
    expect(ran.map((r) => [r.cmd, r.device])).toEqual([["decide", "Phone A"]]);
  });

  it("run once, however often they arrive, also after a restart", async () => {
    const token = await pair();
    let open = (): void => undefined;
    gate = new Promise((r) => { open = r; });
    const body = { id: ID(1), cmd: "act", args: { id: "T-1", action: "retry" } };
    const twice = [call("POST", "/cmd", { token, body }), call("POST", "/cmd", { token, body })];
    await new Promise((r) => setTimeout(r, 80));
    open();
    const [a, b] = await Promise.all(twice);
    expect(a!.body).toEqual({ ok: true, n: 1 });
    expect(b!.body).toEqual(a!.body);
    link.dispose();
    link = make();
    await link.start();
    expect((await call("POST", "/cmd", { token, body })).body).toEqual({ ok: true, n: 1 });
    expect(ran).toHaveLength(1);
    // Cut off in the middle: not run again, and said so.
    link.dispose();
    const saved = JSON.parse(readFileSync(path.join(dir, "link.json"), "utf8")) as { done: Record<string, { result: unknown }> };
    Object.values(saved.done)[0]!.result = null;
    writeFileSync(path.join(dir, "link.json"), JSON.stringify(saved));
    link = make();
    await link.start();
    expect((await call("POST", "/cmd", { token, body })).body).toEqual({ error: "unknown_result" });
    expect(ran).toHaveLength(1);
  });

  it("F6b: 다른 명령이 501건 지나도 첫 명령을 다시 실행하지 않고, 확인을 청한 명령은 같은 번호로 다시 받는다", async () => {
    let ask = true;
    link.dispose();
    link = make({ run: async (cmd, args, from) => {
      if (args.id === "ask" && ask) return { error: "request_confirm" };
      ran.push({ cmd, args, device: from.device });
      return { ok: true, stamp: from.request?.stamp };
    } });
    await link.start();
    const token = await pair("full");
    const send = (n: number, id = "T-1", more = {}) => call("POST", "/cmd", { token, body: { id: ID(n), cmd: "act", args: { id, action: "retry" }, ...more } });
    await send(1000);
    for (let i = 0; i < 501; i += 50) await Promise.all(Array.from({ length: Math.min(50, 501 - i) }, (_, k) => send(2000 + i + k)));
    expect(ran).toHaveLength(502);
    expect((await send(1000)).body).toMatchObject({ ok: true });
    expect(ran).toHaveLength(502);
    expect((await send(1001, "ask")).body).toEqual({ error: "request_confirm" });
    ask = false;
    expect((await send(1001, "ask", { stamp: { createdAt: 1, sentAt: 2, confirmed: true, other: "x" } })).body).toEqual({ ok: true, stamp: { createdAt: 1, sentAt: 2, confirmed: true } });
  }, 30_000);

  it("answers a slow one as still under way, and keeps what came of it", async () => {
    let end!: (r: { error: string }) => void;
    link.dispose();
    link = make({ run: async () => ({ ok: true, pending: true, later: new Promise((r) => { end = r; }) }) as never });
    await link.start();
    const token = await pair("full");
    const body = { id: ID(77), cmd: "act", args: { id: "T-1", action: "server-start" } };
    expect((await call("POST", "/cmd", { token, body })).body).toEqual({ ok: true, pending: true });
    // The phone asks again meanwhile, and Drift is closed meanwhile: neither calls it done.
    expect((await call("POST", "/cmd", { token, body })).body).toEqual({ ok: true, pending: true });
    await vi.waitFor(() => expect(Object.values((JSON.parse(readFileSync(path.join(dir, "link.json"), "utf8")) as { done: Record<string, { result: unknown }> }).done)).toMatchObject([{ result: null }]), { timeout: 3000 });
    end({ error: "port_timeout" });
    await vi.waitFor(async () => expect((await call("POST", "/cmd", { token, body })).body).toEqual({ error: "port_timeout" }));
    expect(link.view().log.filter((l) => l.what === "server-start").map((l) => l.ok)).toEqual([false]);
  });

  it("sends no words of an error, also not of one an earlier version kept", async () => {
    expect(plainReply({ error: "ssh me@box.example:/srv/x failed", say: "x" } as never)).toEqual({ error: "failed" });
    for (const error of ["no_folder", "dirty:3", "place:unreachable", "env:windows_value|TOKEN"]) expect(plainReply({ error } as never)).toEqual({ error });
    link.dispose();
    link = make({ run: async () => { throw new Error("ENOENT /Users/me/secret folder/x"); } });
    await link.start();
    const token = await pair("full");
    expect((await call("POST", "/cmd", { token, body: { id: ID(78), cmd: "act", args: {} } })).body).toEqual({ error: "failed" });
  });

  it("use only files the same phone sent", async () => {
    const token = await pair();
    const other = await pair("full", "Phone B");
    const up = await call("POST", `/upload?name=${encodeURIComponent("..\\..\\메모.txt")}`, { token, raw: "hello" });
    expect(up.body.name).not.toMatch(/[\\/]|^\./);
    const files = [up.body.id];
    expect((await call("POST", "/cmd", { token: other, body: { id: ID(1), cmd: "create", args: { files } } })).body).toEqual({ error: "attachment_missing" });
    expect((await call("POST", "/cmd", { token, body: { id: ID(2), cmd: "create", args: { files: ["../../link.json"] } } })).body).toEqual({ error: "attachment_missing" });
    expect((await call("POST", "/cmd", { token, body: { id: ID(3), cmd: "create", args: { files } } })).body).toMatchObject({ ok: true });
    expect(ran.at(-1)!.args.got).toEqual(["hello"]);
  });
});

describe("what a phone sees", () => {
  it("starts with everything, then only what changed", async () => {
    const token = await pair();
    rows = [{ id: "T-1", title: "One" }, { id: "T-2", title: "Two" }];
    const s = await listen(token);
    await until(() => s.events.length === 2);
    expect(s.events[0]).toMatchObject({ type: "hello", data: { name: "PC", level: "full" } });
    expect(s.events[1]!.data).toEqual({ rows, decisions: [] });
    rows = [{ id: "T-2", title: "Two!" }];
    link.push();
    await until(() => s.events.length === 3);
    expect(s.events[2]!.data).toEqual({ rows: [{ id: "T-2", title: "Two!" }], gone: ["T-1"] });
    link.push();
    await new Promise((r) => setTimeout(r, 400));
    expect(s.events).toHaveLength(3);
    s.close();
  });

  it("gets the news it missed once it is back, and no old news at first", async () => {
    const token = await pair();
    const alert = { kind: "done" as const, taskId: "T-1", title: "One", text: "done", folder: "/p" };
    link.alert(alert);
    const first = await listen(token);
    await until(() => first.events.length === 2);
    expect(first.events[0]!.data.alertN).toBe(1);
    first.close();
    link.alert(alert);
    link.alert(alert);
    const back = await listen(token, 1);
    await until(() => back.events.length === 4);
    expect(back.events.filter((e) => e.type === "alert").map((e) => e.data.n)).toEqual([2, 3]);
    back.close();
  });

  it("files a task shows, no others", async () => {
    const token = await pair();
    expect((await call("GET", "/file?id=T-1&ref=secret", { token })).status).toBe(404);
    expect((await call("GET", "/file?id=T-1&ref=ok", { token })).status).toBe(200);
    const x = { report: { changedFiles: ["src/a.ts"], artifacts: [] }, versions: [{ files: [{ path: "/out/r.docx" }] }], attachments: [{ path: "/in/b.png" }], qa: [{ results: { code: { evidence: ["shot.png"] } } }] } as unknown as TaskView;
    expect([...shownFiles([x])]).toEqual(["src/a.ts", "/out/r.docx", "/in/b.png", "shot.png"]);
    expect(shownFiles([x]).has(".env")).toBe(false);
  });
});

describe("new work and project notes from a phone", () => {
  it("재연결 시 같은 지시 번호를 전달하고 기존 기기의 명령 번호도 지원한다", async () => {
    const token = await pair();
    const send = (n: number, requestId?: string) => call("POST", "/cmd", { token,
      body: { id: ID(n), cmd: "instruct", args: { id: "T-1", text: "원문", requestId } } });
    expect((await send(1, ID(40))).body).toMatchObject({ ok: true });
    link.dispose();
    link = make();
    await link.start();
    expect((await send(1, ID(40))).body).toMatchObject({ ok: true });
    expect(ran).toHaveLength(1);
    await send(2, ID(40));
    await send(3);
    expect(ran[0]!.args.requestId).toContain(ID(40));
    expect(ran[1]!.args.requestId).toBe(ran[0]!.args.requestId);
    expect(ran[2]!.args.requestId).toContain(ID(3));
  });

  it("stays in folders the user opened or a task has run in", async () => {
    const opened = mkdtempSync(path.join(os.tmpdir(), "drift-open-"));
    const notes: Array<{ dir: string; text: string }> = [];
    const began: Array<Record<string, unknown>> = [];
    const ipc = new Map<string, (e: unknown, p?: unknown) => unknown>();
    const state = { tasks: [], settings: normalizeSettings({}), services: {}, agents: { claude: true, codex: true, gemini: false, cursor: false }, signedOut: [], missing: [], hosts: [], accounts: {}, decisions: [], live: {} } as unknown as TasksState;
    link.dispose();
    const service = createMobileService({
      dataDir: () => dir, secrets: { ready: async () => undefined, has: (n: string) => keys.has(n), get: (n: string) => keys.get(n) ?? "", set: async (n: string, v: string) => { keys.set(n, v); return true; } } as never,
      tasks: {
        state: () => state,
        requests: { view: () => ({ ledger: "L", now: 1 }) },
        onDisk: async (r: unknown) => r, done: async (r: unknown) => r,
        begin: async (input: Record<string, unknown>) => { began.push(input); return { ok: true, id: "T-1" }; },
        memory: { list: (d: string) => notes.filter((n) => n.dir === d).map((n) => ({ id: "n", kind: "rule", text: n.text, at: 1, from: "user" })), add: (d: string, _k: unknown, text: string) => { notes.push({ dir: d, text }); return { ok: true }; }, edit: () => [] },
      } as unknown as MobileDeps["tasks"],
      hostName: "PC", appVersion: "1", locale: () => "en", changed: () => undefined, settings: () => undefined, teamRequest: async () => ({ error: "team_unknown" }), pickFolder: async () => opened,
    });
    service.registerIpc({ handle: (n: string, f: never) => void ipc.set(n, f) } as never);
    const ask = (n: string, p?: unknown): Promise<unknown> => Promise.resolve(ipc.get(n)!(null, p));
    mkdirSync(path.join(dir, "mobile"));
    writeFileSync(path.join(dir, "mobile", "link.json"), JSON.stringify({ port: 20_000 + Math.floor(Math.random() * 20_000) }));
    await ask("mobile:set", { on: true });
    link = { view: service.view, dispose: service.dispose, beginPairing: () => void ask("mobile:pair"), answer: (id: string, level: string) => void ask("mobile:answer", { id, level }) } as unknown as Link;
    const token = await pair();
    let n = 0;
    const cmd = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (await call("POST", "/cmd", { token, body: { id: ID(++n), cmd: name, args } })).body;
    expect(await cmd("memory", { folder: opened, text: "x", kind: "rule" })).toEqual({ error: "no_folder" });
    expect(await cmd("create", { goal: "g", folder: opened })).toEqual({ error: "no_folder" });
    await ask("mobile:folder", {});
    expect(service.view().folders).toEqual([opened]);
    expect(await cmd("memory", { folder: opened, text: "Use tabs", kind: "rule" })).toMatchObject({ notes: [{ text: "Use tabs", pinned: false }] });
    expect(await cmd("create", { goal: "g", folder: opened, options: { qa: "always", worktree: "true", permission: "auto" } })).toMatchObject({ ok: true });
    // Refused, not cut: its end may say what must not be done.
    expect(await cmd("create", { goal: "x".repeat(20_001), folder: opened })).toMatchObject({ error: "too_long" });
    // With a number of its own, so that a second try makes no second task.
    expect(began).toEqual([{ goal: "g", requestId: expect.stringMatching(/:command-id-\S+$/), cwd: opened, policy: { qa: "always" }, worktree: true }]);
    // A notice is on the phone's screen for everybody: no folders and passwords of a part's title in it either.
    const heard = await listen(token);
    const bad = { id: "T1.2", rootId: "T1", projectDir: "/a", status: "failed", title: "/Users/hong/secretco/shop password=hunter2 check" } as unknown as TaskView;
    service.notice(bad, "failed");
    await until(() => heard.events.some((e) => JSON.stringify(e.data).includes("T1.2")));
    expect(JSON.stringify(heard.events)).toContain("…/shop");
    expect(JSON.stringify(heard.events)).not.toMatch(/secretco|hunter2/);
    heard.close();
    // A phone that may only answer starts no task by answering.
    await ask("mobile:level", { id: service.view().devices[0]!.id, level: "answer" });
    expect(await cmd("decide", { id: "T1:start:p", option: "start-task" })).toMatchObject({ error: "level" });
    await ask("mobile:level", { id: service.view().devices[0]!.id, level: "full" });
    await ask("mobile:folder", { remove: opened });
    expect((await call("GET", `/memory?folder=${encodeURIComponent(opened)}`, { token })).body).toEqual({ error: "no_folder" });
  });
});
